// Runs the account history of main, of the PR and of main again on the same seeds, then compares every file, link, mode, size and content.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const OUT = process.env.QA_OUT, HERE = import.meta.dirname, W = process.env.GITHUB_WORKSPACE, SHA = { main: process.env.QA_MAIN, pr: process.env.QA_PR }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)); mkdirSync(OUT, { recursive: true })
const log = (s) => { const l = `${new Date().toISOString().slice(11, 23)} ${s}`; console.log(l); appendFileSync(join(OUT, 'log.txt'), l + '\n') }, verdict = (n, ok, m = '') => log(`VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${n} | ${typeof m === 'string' ? m : JSON.stringify(m).slice(0, 3000)}`)
const up = () => spawnSync('wsl.exe', ['--list', '--running', '--quiet'], { encoding: 'utf16le' }).stdout.split(/\r?\n/).map((x) => x.trim()).filter((x) => /^qa/.test(x))
const VOLATILE = new Set(['firstSharedAt', 'lastSharedAt', 'updatedAt', 'mtimeMs', 'manifest', 'recountAt', 'recheckAt'])
const drop = (v) => (Array.isArray(v) ? v.map(drop) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !VOLATILE.has(k)).map(([k, x]) => [k, drop(x)])) : v)
const name = (k) => k.replace(/(\.orca-pre-share-db\/)\d+/, '$1N').replace(/\.\d+(\.orca-profile-merge)/, '.N$1')
const load = (d, s) => { const o = {}; for (const [k, v] of Object.entries(JSON.parse(readFileSync(join(OUT, d, s + '.json'), 'utf8')))) { const e = { ...v }; if (/\.orca-history-|orca\/claude-profiles\/.*\.json$/.test(k) && e.text !== undefined) { try { e.text = JSON.stringify(drop(JSON.parse(e.text))); delete e.size; delete e.sha } catch {} } o[name(k)] = JSON.stringify(e) } return o }
const differ = (x, y) => [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => x[k] !== y[k]).map((k) => ({ file: k, main: x[k]?.slice(0, 300) ?? 'absent', other: y[k]?.slice(0, 300) ?? 'absent' }))
const STEPS = ['0-seed', '1-codex-shared', '2-codex-shared-again', '3-codex-unshared', '4-codex-shared-after-undo', '5-claude-setup', '6-claude-setup-again', '7-claude-settings-changed', '8-claude-address']
try {
  spawn('wsl.exe', ['-d', 'qarun', '-u', 'root', '--', 'sleep', '7200'], { stdio: 'ignore' }).unref(); spawnSync('wsl.exe', ['--terminate', 'qastop']); for (let i = 0; i < 30 && !(up().includes('qarun') && !up().includes('qastop')); i++) await sleep(1000); log('running ' + up())
  const seen = []; let watching = true; const watch = (async () => { while (watching) { const r = up(); if (r.includes('qastop')) seen.push(new Date().toISOString().slice(11, 23)); await sleep(700) } })()
  for (const [side, tree] of [['main1', 'main'], ['pr', 'pr'], ['main2', 'main']]) {
    const dir = join(OUT, side), root = join(W, tree); mkdirSync(dir, { recursive: true }); copyFileSync(join(HERE, 'history-equal.test.ts'), join(root, 'src/main/codex/history/shared-store/qa-history-equal.test.ts'))
    const guest = `/mnt/${W[0].toLowerCase()}${W.slice(2).replaceAll('\\', '/')}/qa-harness/qa/history-equal-guest.cjs`; const env = { ...process.env, QA_SIDE: dir, QA_SIDE_SHA: SHA[tree], QA_GUEST: guest, QA_USERDATA: join(W, 'made-up-data') }
    const code = await new Promise((r) => { const p = spawn('cmd.exe', ['/d', '/s', '/c', '"pnpm test src/main/codex/history/shared-store/qa-history-equal.test.ts --maxWorkers=1"'], { cwd: root, env, windowsVerbatimArguments: true }); let t = ''; p.stdout.on('data', (d) => { t += d }); p.stderr.on('data', (d) => { t += d }); p.on('close', (c) => { writeFileSync(join(dir, 'vitest.txt'), t); r(c) }) })
    log(`${side} @${SHA[tree]} exit ${code}\n${existsSync(join(dir, 'side.txt')) ? readFileSync(join(dir, 'side.txt'), 'utf8') : 'no steps'}`) }
  watching = false; await watch
  const raw = (d, s) => JSON.parse(readFileSync(join(OUT, d, s + '.json'), 'utf8')), A = '.local/share/orca/codex-accounts/qa-a/home/', C = '.local/share/orca/claude-profiles/', cleanup = (d, s) => Object.entries(raw(d, s)).filter(([k]) => /orca-history-cleanup\.json$/.test(k)).map(([, v]) => JSON.parse(v.text))
  for (const d of ['main1', 'pr', 'main2']) { // the work must really have happened, or "equal" says nothing
    verdict(`${d}: Codex shared`, !!raw(d, '1-codex-shared')[A + 'sessions']?.link && cleanup(d, '1-codex-shared').some((x) => JSON.stringify(x).includes('"sharedPasses":1')), cleanup(d, '1-codex-shared')); verdict(`${d}: Codex unshared again`, !!raw(d, '3-codex-unshared')[A + 'sessions']?.dir, raw(d, '3-codex-unshared')[A + 'sessions'])
    verdict(`${d}: Claude set up`, ['qa-ca', 'qa-cb'].every((k) => raw(d, '5-claude-setup')[`${C}${k}/profile.json`] && raw(d, '5-claude-setup')[`${C}${k}/home/projects`]?.link)); verdict(`${d}: third Claude setup brings the new setting`, /qa-new/.test(raw(d, '7-claude-settings-changed')[`${C}qa-ca/home/settings.json`]?.text ?? '')) }
  for (const s of STEPS) { const m = load('main1', s), control = differ(m, load('main2', s)), pr = differ(m, load('pr', s)); if (control.length) { verdict(`${s}: main twice is the same`, null, control); const known = new Set(control.map((x) => x.file)); verdict(`${s}: PR equals main outside those`, !pr.some((x) => !known.has(x.file)), pr.filter((x) => !known.has(x.file))) } else verdict(`${s}: PR equals main, ${Object.keys(m).length} entries`, !pr.length, pr) }
  const tmp = STEPS.flatMap((s) => Object.keys(raw('pr', s)).filter((k) => /\.tmp$/.test(k))); verdict('no .tmp left', !tmp.length, tmp)
  const runs = (d) => { const r = JSON.parse(readFileSync(join(OUT, d, 'runs.json'), 'utf8')); return { runs: r.helperRuns.length, distros: [...new Set(r.helperRuns.map((x) => x.distro))].join(), warned: r.warned } }; for (const d of ['main1', 'pr', 'main2']) log(`RUNS ${d} ${JSON.stringify(runs(d)).slice(0, 2500)}`)
  verdict('the stopped distro never ran', !seen.length && !up().includes('qastop'), seen.slice(0, 20))
} catch (e) { log('CASE THREW ' + e.stack) }
