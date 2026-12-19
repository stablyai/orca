#!/usr/bin/env node
// Idle RSS smoke: Electron main + renderer + terminal daemon with 10 mock workers, against a 1.5 GB budget.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  classify,
  descendantsOf,
  parseUnixProcesses,
  readProcessRows
} from '../idle-cpu/idle-cpu-process-sampling.mjs'

const BUDGETED_ROLES = ['main', 'renderer', 'daemon']
const WORKER_COUNT = 10
const WORKER_MARKER = 'quibo-mock-worker'
const WORKER_COMMAND = `node -e "setInterval(String,60000)" ${WORKER_MARKER}`
const SAMPLE_COUNT = 5
const MIB = 1024 * 1024

const USAGE = `Usage: node config/scripts/performance/ram-budget/run-ram-budget-smoke.mjs [options]

Launches the built app hidden with ${WORKER_COUNT} mock workers (macOS/Linux; build first with
\`pnpm exec electron-vite build --mode e2e\`). Exits 1 when over budget.

  --budget-mb <n>  RSS budget for main + renderer + daemon (default 1536)
  --settle-ms <n>  Idle wait before sampling (default 30000)
  --ps-file <path> Dry run: sum saved \`ps -axo pid=,ppid=,pcpu=,rss=,cputime=,command=\` output
  --pid <n>        Electron main pid inside --ps-file`

/** Daemons are detached from main, so they are matched separately from main's process tree. */
function summarize(rows, rootPid, daemonPids) {
  const isDaemon = (row) =>
    daemonPids ? daemonPids.includes(row.pid) : classify(row, rootPid) === 'daemon'
  const tree = new Set(descendantsOf(rows, rootPid).map((row) => row.pid))
  const totals = { main: 0, renderer: 0, daemon: 0 }
  const processes = []
  for (const row of rows) {
    if (!tree.has(row.pid) && !isDaemon(row)) {
      continue
    }
    const role = isDaemon(row) ? 'daemon' : classify(row, rootPid)
    if (BUDGETED_ROLES.includes(role)) {
      totals[role] += row.rssBytes
    }
    processes.push({ pid: row.pid, role, rssBytes: row.rssBytes })
  }
  const missing = BUDGETED_ROLES.filter((role) => !processes.some((p) => p.role === role))
  if (missing.length > 0) {
    throw new Error(`No ${missing.join(', ')} process found; refusing to report a partial total`)
  }
  const totalBytes = totals.main + totals.renderer + totals.daemon
  return { totals, totalBytes, processes }
}

function report({ totals, totalBytes, processes }, budgetBytes) {
  const mb = (bytes) => `${(bytes / MIB).toFixed(1)} MB`
  for (const p of processes) {
    const note = BUDGETED_ROLES.includes(p.role) ? '' : ' (not budgeted)'
    console.log(`  pid ${p.pid} ${p.role}: ${mb(p.rssBytes)}${note}`)
  }
  for (const role of BUDGETED_ROLES) {
    console.log(`${role}: ${mb(totals[role])}`)
  }
  const passed = totalBytes <= budgetBytes
  console.log(`total: ${mb(totalBytes)} / budget ${mb(budgetBytes)} -> ${passed ? 'PASS' : 'FAIL'}`)
  return passed
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function measureLiveApp(settleMs) {
  if (process.platform === 'win32') {
    throw new Error('Live measurement supports macOS and Linux only')
  }
  const { _electron: electron } = await import('@stablyai/playwright-test')
  const { readDaemonPids, stopCopyDaemons } = await import('../fleet-gate/fleet-gate-copies.mjs')
  const { createCompletedOnboardingProfile } =
    await import('../../windows-apphang-repro/wsl-workspace-fixture.mjs')
  const root = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)))
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'quibo-ram-'))
  const home = path.join(userDataDir, 'home')
  mkdirSync(home)
  createCompletedOnboardingProfile(userDataDir)
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = process.env
  let app
  try {
    app = await electron.launch({
      args: [
        path.join(root, 'out', 'main', 'index.js'),
        '--use-mock-keychain',
        '--password-store=basic'
      ],
      env: {
        ...env,
        NODE_ENV: 'development',
        HOME: home,
        ORCA_BACKGROUND_LAUNCH: '1',
        ORCA_E2E_HEADLESS: '1',
        ORCA_E2E_USER_DATA_DIR: userDataDir,
        ORCA_E2E_HOME_DIR: home
      }
    })
    const page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForFunction(
      () => window.__store?.getState().workspaceSessionReady === true,
      null,
      { timeout: 60_000 }
    )
    for (let i = 0; i < WORKER_COUNT; i += 1) {
      await page.evaluate(
        ({ cwd, command }) => window.api.pty.spawn({ cols: 80, rows: 24, cwd, command }),
        { cwd: home, command: WORKER_COMMAND }
      )
    }
    await sleep(settleMs)
    const samples = []
    for (let i = 0; i < SAMPLE_COUNT; i += 1) {
      const rows = readProcessRows()
      const workers = rows.filter(
        (row) => row.command.includes(WORKER_MARKER) && /(^|\/)node /.test(row.command)
      ).length
      if (workers < WORKER_COUNT) {
        throw new Error(`Only ${workers}/${WORKER_COUNT} mock workers are running`)
      }
      samples.push(summarize(rows, app.process().pid, readDaemonPids(userDataDir)))
      await sleep(1_000)
    }
    // Peak sample, so a transient spike is not averaged away.
    return samples.reduce((peak, next) => (next.totalBytes > peak.totalBytes ? next : peak))
  } finally {
    await app?.close().catch((error) => console.error('Could not close the app', error))
    // A normal quit leaves the daemon and its shells running.
    await stopCopyDaemons(userDataDir)
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

const { values } = parseArgs({
  options: {
    'budget-mb': { type: 'string', default: '1536' },
    'settle-ms': { type: 'string', default: '30000' },
    'ps-file': { type: 'string' },
    pid: { type: 'string' },
    help: { type: 'boolean' }
  }
})

if (values.help) {
  console.log(USAGE)
} else {
  const budgetBytes = Number(values['budget-mb']) * MIB
  if (!(budgetBytes > 0)) {
    throw new Error(`Invalid --budget-mb: ${values['budget-mb']}`)
  }
  let summary
  if (values['ps-file']) {
    console.log('Dry run: summing saved ps output, not a live measurement')
    const rows = parseUnixProcesses(readFileSync(values['ps-file'], 'utf8'))
    summary = summarize(rows, Number(values.pid))
  } else {
    summary = await measureLiveApp(Number(values['settle-ms']))
  }
  process.exitCode = report(summary, budgetBytes) ? 0 : 1
}
