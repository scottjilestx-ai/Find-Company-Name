#!/usr/bin/env node

const dns = require('dns');
const fs = require('fs');
const path = require('path');

// ─── Configuration ──────────────────────────────────────────────────────────
const CONFIG = {
  MAX_DURATION_MINUTES: parseFloat(process.env.DURATION || 10),
  QUERIES_PER_SECOND:   parseInt(process.env.QPS || 20, 10),
  RESULTS_DIR:          path.join(__dirname, 'results'),
  SUFFIX:               '.com',
};

// Use system default DNS (custom servers like 8.8.8.8 may be blocked by firewalls)
const resolver = new dns.promises.Resolver();
const QUERY_TIMEOUT_MS = 3000; // 3 second timeout per query

// ─── Word Lists ─────────────────────────────────────────────────────────────
// Curated for AI + algorithmic trading + investing themes

const WORDS_AI_TECH = [
  'alpha','apex','algo','auto','bolt','byte','core','cyber','data','deep',
  'edge','flux','grid','hyper','intel','logic','mach','meta','nano','neo',
  'net','nexus','node','nova','omega','optic','pixel','prime','pulse','quant',
  'rapid','sigma','smart','sonic','spark','swift','sync','synth','turbo',
  'ultra','vex','volt','warp','zen','zero','arc','atom','aura','axis',
  'beam','bit','bloc','chip','cloud','code','cog','craft','droid','echo',
  'fiber','gen','giga','hash','hex','hub','ion','iris','kite','laser',
  'link','matrix','mesh','mind','morph','orbit','phase','proto','radar',
  'scan','scope','shift','tensor','token','vector','vortex','wave',
];

const WORDS_FINANCE = [
  'atlas','bear','bull','buy','cash','coin','delta','equity','fund','gain',
  'gold','hedge','index','iron','lead','lux','mark','mint','peak','profit',
  'rally','reef','rise','rock','sage','scale','scout','sharp','signal',
  'sky','stack','stake','steel','stone','surge','titan','trade','trend',
  'trust','valor','vault','yield','bond','cap','chart','clip','crest',
  'deal','dock','draft','earn','firm','flow','fort','gem','grip','guild',
  'harbor','ledger','lever','loom','market','noble','pact','prime','rank',
  'ramp','seed','shield','summit','tally','trove','wealth',
];

const WORDS_QUALITY = [
  'ace','agile','base','bay','blue','bold','bright','calm','clear','dawn',
  'drift','ember','fast','fire','flash','forge','frost','glow','grand',
  'haze','ice','jade','jet','keen','lake','lark','light','lion','loop',
  'north','oak','pine','port','quest','rain','ray','red','ridge','river',
  'root','salt','sand','sea','shade','shore','silk','silver','snow','south',
  'spring','star','storm','sun','thorn','tide','trail','vine','west','wild',
  'wind','wing','wolf','wood','ash','birch','brook','cape','cliff','coral',
  'crow','dove','drake','dusk','elm','fern','flint','fox','glen','grove',
  'hawk','heron','hill','ivy','marsh','moss','otter','owl','pebble','pike',
  'raven','reed','slate','spruce','stone','swift','teal','wren',
];

// Merge and deduplicate
const ALL_WORDS = [...new Set([
  ...WORDS_AI_TECH,
  ...WORDS_FINANCE,
  ...WORDS_QUALITY,
])].sort();

// ─── Combo Generator ────────────────────────────────────────────────────────

function generateCombos(words, maxLen = 12) {
  const combos = [];
  for (let i = 0; i < words.length; i++) {
    for (let j = 0; j < words.length; j++) {
      if (i === j) continue;
      const combo = words[i] + words[j];
      if (combo.length <= maxLen) {
        combos.push(combo);
      }
    }
  }
  // Shuffle so we don't always check alphabetically — find gems early
  for (let i = combos.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [combos[i], combos[j]] = [combos[j], combos[i]];
  }
  return combos;
}

// ─── DNS Availability Check ─────────────────────────────────────────────────

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT')), ms)),
  ]);
}

async function checkDomain(domain) {
  try {
    await withTimeout(resolver.resolve4(domain), QUERY_TIMEOUT_MS);
    return { domain, available: false, error: null };
  } catch (err) {
    const code = err.code || err.message;
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      // No A records — check NS to be thorough
      try {
        await withTimeout(resolver.resolveNs(domain), QUERY_TIMEOUT_MS);
        return { domain, available: false, error: null }; // has NS, registered
      } catch (nsErr) {
        const nsCode = nsErr.code || nsErr.message;
        if (nsCode === 'ENOTFOUND' || nsCode === 'ENODATA') {
          return { domain, available: true, error: null };
        }
        return { domain, available: false, error: nsCode };
      }
    }
    if (code === 'SERVFAIL') {
      return { domain, available: false, error: 'SERVFAIL' };
    }
    if (code === 'TIMEOUT' || code === 'ETIMEOUT') {
      return { domain, available: false, error: 'TIMEOUT' };
    }
    return { domain, available: false, error: code };
  }
}

// ─── Rate Limiter ───────────────────────────────────────────────────────────

function createRateLimiter(perSecond) {
  const interval = 1000 / perSecond;
  let lastTime = 0;

  return async function wait() {
    const now = Date.now();
    const elapsed = now - lastTime;
    if (elapsed < interval) {
      await new Promise(r => setTimeout(r, interval - elapsed));
    }
    lastTime = Date.now();
  };
}

// ─── Display ────────────────────────────────────────────────────────────────

function formatTime(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function clearScreen() {
  process.stdout.write('\x1B[2J\x1B[H');
}

function renderDisplay(state) {
  const elapsed = Date.now() - state.startTime;
  const pct = state.total > 0 ? ((state.checked / state.total) * 100).toFixed(1) : '0.0';
  const barWidth = 40;
  const filled = Math.round((state.checked / state.total) * barWidth);
  const bar = '█'.repeat(filled) + '░'.repeat(barWidth - filled);
  const actualRate = state.checked > 0 ? (state.checked / (elapsed / 1000)).toFixed(1) : '0';
  const timeLeft = state.checked > 0
    ? formatTime(((state.total - state.checked) / (state.checked / (elapsed / 1000))) * 1000)
    : '--:--';

  clearScreen();

  console.log('╔══════════════════════════════════════════════════════╗');
  console.log('║        🔍  Domain Finder — .com Search              ║');
  console.log('╠══════════════════════════════════════════════════════╣');
  console.log(`║  Elapsed: ${formatTime(elapsed)}   |   ETA: ${timeLeft}`.padEnd(55) + '║');
  console.log(`║  [${bar}] ${pct}%`.padEnd(55) + '║');
  console.log(`║  Checked: ${state.checked.toLocaleString()} / ${state.total.toLocaleString()}   |   Rate: ${actualRate}/s`.padEnd(55) + '║');
  console.log(`║  Errors: ${state.errors}   |   Available: ${state.available.length}`.padEnd(55) + '║');
  console.log('╠══════════════════════════════════════════════════════╣');

  if (state.current) {
    console.log(`║  Checking: ${state.current}`.padEnd(55) + '║');
  } else {
    console.log('║'.padEnd(55) + '║');
  }

  console.log('╠══════════════════════════════════════════════════════╣');

  if (state.available.length === 0) {
    console.log('║  No available domains found yet...'.padEnd(55) + '║');
  } else {
    console.log('║  ✅ Available domains:'.padEnd(55) + '║');
    const show = state.available.slice(-15); // show last 15
    for (const d of show) {
      console.log(`║    ${d}`.padEnd(55) + '║');
    }
    if (state.available.length > 15) {
      console.log(`║    ... and ${state.available.length - 15} more (see results/available.txt)`.padEnd(55) + '║');
    }
  }

  console.log('╠══════════════════════════════════════════════════════╣');
  console.log('║  Press Ctrl+C to stop early and see final results   ║');
  console.log('╚══════════════════════════════════════════════════════╝');
}

// ─── File Logging ───────────────────────────────────────────────────────────

function ensureResultsDir() {
  if (!fs.existsSync(CONFIG.RESULTS_DIR)) {
    fs.mkdirSync(CONFIG.RESULTS_DIR, { recursive: true });
  }
}

function appendLog(line) {
  fs.appendFileSync(path.join(CONFIG.RESULTS_DIR, 'checked.log'), line + '\n');
}

function writeAvailable(domains) {
  fs.writeFileSync(
    path.join(CONFIG.RESULTS_DIR, 'available.txt'),
    domains.join('\n') + (domains.length ? '\n' : '')
  );
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  ensureResultsDir();

  // Clear previous log
  fs.writeFileSync(path.join(CONFIG.RESULTS_DIR, 'checked.log'), '');
  fs.writeFileSync(path.join(CONFIG.RESULTS_DIR, 'available.txt'), '');

  const combos = generateCombos(ALL_WORDS, 12);

  const state = {
    startTime: Date.now(),
    total: combos.length,
    checked: 0,
    errors: 0,
    available: [],
    current: '',
  };

  const deadline = Date.now() + CONFIG.MAX_DURATION_MINUTES * 60 * 1000;
  const rateLimiter = createRateLimiter(CONFIG.QUERIES_PER_SECOND);
  let stopping = false;

  console.log(`Generated ${combos.length.toLocaleString()} domain candidates from ${ALL_WORDS.length} words.`);
  console.log(`Rate limit: ${CONFIG.QUERIES_PER_SECOND} queries/sec | Max runtime: ${CONFIG.MAX_DURATION_MINUTES} min`);
  console.log('Starting in 2 seconds...\n');
  await new Promise(r => setTimeout(r, 2000));

  // Graceful shutdown
  process.on('SIGINT', () => {
    stopping = true;
  });

  // Header for log file
  appendLog(`# Domain Finder Log — ${new Date().toISOString()}`);
  appendLog(`# Words: ${ALL_WORDS.length} | Combos: ${combos.length} | QPS: ${CONFIG.QUERIES_PER_SECOND}`);
  appendLog(`# Format: domain | status | timestamp`);
  appendLog('---');

  let displayInterval = setInterval(() => renderDisplay(state), 500);

  for (const combo of combos) {
    if (stopping || Date.now() > deadline) break;

    const domain = combo + CONFIG.SUFFIX;
    state.current = domain;

    await rateLimiter();

    const result = await checkDomain(domain);
    state.checked++;

    if (result.error) {
      state.errors++;
      appendLog(`${domain} | ERROR:${result.error} | ${new Date().toISOString()}`);
    } else if (result.available) {
      state.available.push(domain);
      writeAvailable(state.available);
      appendLog(`${domain} | AVAILABLE | ${new Date().toISOString()}`);
    } else {
      appendLog(`${domain} | TAKEN | ${new Date().toISOString()}`);
    }
  }

  clearInterval(displayInterval);

  // Final summary
  clearScreen();
  const elapsed = Date.now() - state.startTime;
  console.log('\n══════════════════════════════════════════════════════');
  console.log('  Domain Finder — Final Results');
  console.log('══════════════════════════════════════════════════════');
  console.log(`  Total checked:   ${state.checked.toLocaleString()} / ${state.total.toLocaleString()}`);
  console.log(`  Time elapsed:    ${formatTime(elapsed)}`);
  console.log(`  Errors:          ${state.errors}`);
  console.log(`  Avg rate:        ${(state.checked / (elapsed / 1000)).toFixed(1)}/s`);
  console.log('──────────────────────────────────────────────────────');

  if (state.available.length === 0) {
    console.log('  No available .com domains found in this run.');
  } else {
    console.log(`  ✅ ${state.available.length} available domain(s) found:\n`);
    for (const d of state.available) {
      console.log(`    ${d}`);
    }
  }

  console.log('\n──────────────────────────────────────────────────────');
  console.log(`  Full log:      ${path.join(CONFIG.RESULTS_DIR, 'checked.log')}`);
  console.log(`  Available:     ${path.join(CONFIG.RESULTS_DIR, 'available.txt')}`);
  console.log('══════════════════════════════════════════════════════\n');

  if (state.checked < state.total) {
    const reason = stopping ? 'User stopped (Ctrl+C)' : 'Time limit reached';
    console.log(`  Stopped: ${reason}. ${state.total - state.checked} combos remaining.`);
    console.log('  Run again to continue with different random order.\n');
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
