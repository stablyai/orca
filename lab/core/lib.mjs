// Shared by seed.mjs and core.mjs. CI only: it starts the unpackaged app with its own home and profile.
import { _electron as electron } from '@stablyai/playwright-test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
// The window is really shown: a hidden one draws once a second. Only ever on the runner's own virtual display.
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.DISPLAY !== ':99') throw new Error('CI only')
export const ROOT = path.resolve(import.meta.dirname, '../..'), LAB = '/home/runner/lab', UD = `${LAB}/cur/ud`, HOME = `${LAB}/cur/home`, REPOS = `${LAB}/repos/wt`, STUB = `${LAB}/stub`
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const must = (c, m) => { if (!c) throw new Error(m) }
export const sh = (c) => { const r = spawnSync('bash', ['-c', c], { encoding: 'utf8', maxBuffer: 1 << 28 }); must(r.status === 0, `${c.slice(0, 90)}: ${r.stderr.slice(-300)}`); return r.stdout.trim() }
export const until = async (what, f, ms, every = 50) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; last = v } catch (e) { last = e.message } if (Date.now() > end) throw new Error(`timed out: ${what}: ${String(last).slice(0, 200)}`); await sleep(every) } }
const SHIPPED = `${ROOT}/out/shipped/orca-runtime`, CORES = { bun: `${ROOT}/out/desktop-bun-aot-core/orca-runtime-core`, list: `${ROOT}/out/desktop-bun-aot-core-list/orca-runtime-core`, rec: `${ROOT}/out/desktop-bun-aot-core-rec/orca-runtime-core` }
// 'bun-one' is 'bun' with the kernel mapping one page per fault; 'list' is the program with the new start order, 'rec' the one that records it.
export const coreOf = (side) => CORES[side.split('-')[0]]
// Packaged apps keep the terminal daemon on Node; the development override alone would put it on Bun. exec leaves no extra process.
const helperLauncher = (program) => {
  const file = `${LAB}/launch-${path.basename(program)}`
  fs.writeFileSync(file, `#!/bin/bash
if [ "$1 $2" = "--orca-internal-child daemon-entry" ]; then
  shift 2; unset BUN_OPTIONS BUN_BE_BUN ORCA_TERMINAL_HOST_BIN; export ELECTRON_RUN_AS_NODE=1
  exec '${createRequire(`${ROOT}/package.json`)('electron')}' --max-semi-space-size=4 '${ROOT}/out/main/daemon-entry.js' "$@"
fi
exec '${program}' "$@"
`, { mode: 0o755 })
  return file
}
export const sideEnv = (side) => ({
  ORCA_DESKTOP_CORE_OWNER: side.startsWith('main') ? 'main' : 'backend',
  // One Bun program per side: what ships today, or the one that also holds the core.
  ORCA_DESKTOP_BUN_AOT_RUNTIME: helperLauncher(coreOf(side) ?? SHIPPED),
  // Read only by the line the workflow adds: a core on Bun otherwise always starts the daemon from its own program.
  ...(coreOf(side) ? { ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME: coreOf(side), ORCA_LAB_DAEMON: helperLauncher(coreOf(side)) } : {}),
  ...(side === 'rec' ? { BUN_AOT_ORDER_OUT: `${LAB}/orders/p-%p.order` } : {})
})
export async function launch(side, log) {
  for (const d of ['.config', '.cache', '.local/share', '.claude', '.codex', 'tmp']) fs.mkdirSync(`${HOME}/${d}`, { recursive: true })
  if (!fs.existsSync(`${HOME}/.bashrc`)) fs.writeFileSync(`${HOME}/.bashrc`, "PS1='$ '\nHISTFILE=\n")
  const at = Date.now(), errors = [], out = fs.createWriteStream(log, { flags: 'a' })
  const app = await electron.launch({
    executablePath: createRequire(`${ROOT}/package.json`)('electron'),
    args: ['--no-sandbox', '--disable-gpu', '--disable-gpu-compositing', '--disable-gpu-sandbox', '--disable-dev-shm-usage', '--in-process-gpu', '--ozone-platform=x11', '--password-store=basic', ROOT],
    timeout: 120000,
    env: {
      PATH: `${STUB}:${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, LANG: 'C.UTF-8', SHELL: '/bin/bash', USER: 'runner', DISPLAY: process.env.DISPLAY, HOME, TMPDIR: `${HOME}/tmp`,
      XDG_CONFIG_HOME: `${HOME}/.config`, XDG_CACHE_HOME: `${HOME}/.cache`, XDG_DATA_HOME: `${HOME}/.local/share`, CLAUDE_CONFIG_DIR: `${HOME}/.claude`, CODEX_HOME: `${HOME}/.codex`,
      NODE_ENV: 'development', ORCA_E2E_FOREGROUND: '1', ORCA_E2E_USER_DATA_DIR: UD, ORCA_E2E_HOME_DIR: HOME, ORCA_USER_DATA: UD, ORCA_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1', ...sideEnv(side)
    }
  })
  const child = app.process()
  const take = (b) => { out.write(b); for (const l of String(b).split('\n')) if (/not registered|No lazy IPC handler|Lazy group loaded|Dropped unlisted|unavailable|Backend.*(exit|fail|crash)|worker.*fail|ERR_|Unhandled/i.test(l)) errors.push(l.slice(0, 260)) }
  child.stderr?.on('data', take); child.stdout?.on('data', take)
  await app.firstWindow({ timeout: 120000 })
  const page = await until('session ready', async () => { for (const p of app.windows()) if (await p.evaluate(() => window.__store?.getState().workspaceSessionReady === true).catch(() => false)) return p }, 120000, 20)
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(`window: ${m.text().slice(0, 260)}`); out.write(`window: ${m.text()}\n`) } })
  const windowMs = Date.now() - at
  await until('the core answers', () => page.evaluate(async () => (await window.api.runtime.call({ method: 'worktree.list', params: { limit: 5 } })).ok), 120000, 20)
  return { app, page, child, errors, at, windowMs, coreMs: Date.now() - at, close: async () => { await Promise.race([app.close().catch(() => {}), sleep(40000)]); if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); errors.push('the app had to be killed at quit') } out.end(); if (side === 'rec') spawnSync('bash', ['-c', 'for i in $(seq 60); do pgrep -f [o]rca-runtime-core.--orca >/dev/null || break; sleep .5; done']); spawnSync('bash', ['-c', 'pkill -9 -f daemon-entry; pkill -9 -f orca-terminal-host; pkill -9 -f terminal-streamer; pkill -9 -f orca-runtime; sleep 1']) } }
}
export const rpc = (page, method, params = {}) => page.evaluate(async (a) => { const r = await window.api.runtime.call(a); if (!r.ok) throw new Error(`${a.method}: ${JSON.stringify(r.error).slice(0, 300)}`); return r.result }, { method, params })
export const worktrees = async (page) => (await rpc(page, 'worktree.list', { limit: 5000 })).worktrees.filter((w) => /\/wt\/wt-\d{4}$/.test(w.path)).sort((a, b) => (a.path < b.path ? -1 : 1))
export const addRepo = (page, i) => page.evaluate(async (p) => { const r = await window.api.repos.add({ path: p, kind: 'git' }); if ('error' in r) throw new Error(JSON.stringify(r.error)); const s = window.__store.getState(); await s.fetchRepos({ runtimeEnvironmentId: null }); await s.fetchWorktrees(r.repo.id, { requireAuthoritative: true }); return r.repo.id }, `${REPOS}/wt-${String(i).padStart(4, '0')}`)
export const show = (page, id) => page.evaluate((w) => { const s = window.__store.getState(); if (s.activeView !== 'terminal') s.setActiveView('terminal'); s.setActiveWorktree(w) }, id)
export const showTerminal = (page, w, t) => page.evaluate(({ w, t }) => { const s = window.__store.getState(); if (s.activeView !== 'terminal') s.setActiveView('terminal'); s.setActiveWorktree(w); if (t) { window.__store.getState().setActiveTab?.(t); window.__store.getState().setActiveTabType?.('terminal', w) } }, { w, t })
export const text = (page) => page.evaluate(() => { const r = [...document.querySelectorAll('.xterm-rows')].find((x) => x.checkVisibility() && x.offsetParent); return r ? [...r.children].map((c) => c.textContent).join('\n') : '' })
export const dialogs = async (page) => { for (let i = 0; i < 6 && (await page.evaluate(() => Boolean(document.querySelector('[role="dialog"]')))); i++) { await page.keyboard.press('Escape'); await sleep(400) } return page.evaluate(() => document.querySelector('[role="dialog"]')?.textContent.slice(0, 120) ?? '') }
