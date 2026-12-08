// Hidden test-copy Electron launcher with strict stdio:'ignore', verified PID cleanup, and hard timeouts.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  copyProfile,
  descendantPids,
  readDaemonPids,
  stopCopyDaemons
} from '../fleet-gate/fleet-gate-copies.mjs'
import { CdpClient, waitForTarget } from './cdp-client.mjs'
import { prepareIsolatedAppEnv } from './rig-safety.mjs'
import { installMainTelemetryProbe, installRendererTelemetryProbe } from './telemetry-probes.mjs'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..')

export { copyProfile }

export async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

export function readProcessIdentity(pid) {
  const result = spawnSync('ps', ['-o', 'lstart=,command=', '-p', String(pid)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }
  })
  if (result.status !== 0 || !result.stdout) {
    return null
  }
  return result.stdout.trim() || null
}

function recordPid(pidLog, entry) {
  if (!pidLog) {
    return
  }
  fs.mkdirSync(path.dirname(pidLog), { recursive: true })
  fs.appendFileSync(pidLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
}

function killIfSameIdentity(pid, expectedIdentity, signal) {
  if (!Number.isInteger(pid) || pid <= 1 || !expectedIdentity) {
    return false
  }
  const current = readProcessIdentity(pid)
  if (!current || current !== expectedIdentity) {
    return false
  }
  try {
    process.kill(pid, signal)
    return true
  } catch {
    return false
  }
}

/** Reads total physical footprint / RSS (MB) for a process tree on macOS/Linux. */
export function sampleProcessTreeMemoryMb(rootPid) {
  const pids = [rootPid, ...safeDescendants(rootPid)]
  let totalRssKb = 0
  for (const pid of pids) {
    const r = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const kb = Number.parseInt((r.stdout ?? '').trim(), 10)
    if (Number.isFinite(kb) && kb > 0) {
      totalRssKb += kb
    }
  }
  return { processCount: pids.length, rssMb: Math.round(totalRssKb / 1024) }
}

function safeDescendants(rootPid) {
  try {
    return descendantPids(rootPid)
  } catch {
    return []
  }
}

/** Measures current on-disk byte sizes for key profile SQLite databases and their WAL/SHM files. */
export function measureProfileDiskBytes(userDataDir) {
  const files = new Map()
  const walk = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) {
      return
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'profiles' || depth === 1 || entry.name === 'logs') {
          walk(full, depth + 1)
        }
      } else if (
        entry.isFile() &&
        /(profile-state\.db|orchestration\.db|agent-session-domain\.db|agent-session-journal\.db|orca-data\.json|window-list|main\.trace\.ndjson)/.test(
          entry.name
        )
      ) {
        try {
          const stat = fs.statSync(full)
          files.set(path.relative(userDataDir, full), stat.size)
        } catch {}
      }
    }
  }
  walk(userDataDir, 0)
  return Object.fromEntries(files)
}

export async function launchHiddenOrca({
  userDataDir,
  sandboxHome,
  pidLog,
  label = 'large-profile',
  extraEnv = {},
  appRoot = REPO_ROOT,
  captureBootProfile = false,
  bootTimeoutMs = 120_000
}) {
  const resolvedAppRoot = path.resolve(appRoot)
  const outMain = path.join(resolvedAppRoot, 'out', 'main', 'index.js')
  if (!fs.existsSync(outMain)) {
    throw new Error(`Missing built app at ${outMain}. Build with electron-vite --mode e2e first.`)
  }
  // Fail before spawning Electron if env isolation would touch real user hooks or profile.
  const launchEnv = prepareIsolatedAppEnv(userDataDir, extraEnv, { sandboxHome })
  const executablePath = createRequire(path.join(resolvedAppRoot, 'package.json'))('electron')
  const cdpPort = await findFreePort()
  const inspectPort = await findFreePort()
  const args = [
    `--remote-debugging-port=${cdpPort}`,
    `--inspect=127.0.0.1:${inspectPort}`,
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=MacWebContentsOcclusion',
    resolvedAppRoot,
    ...(process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [])
  ]

  const launchedAt = Date.now()
  // stdio:'ignore' prevents crashpad-handler/daemon inherited pipes from keeping Node alive.
  const child = spawn(executablePath, args, {
    cwd: resolvedAppRoot,
    env: launchEnv,
    stdio: 'ignore',
    detached: false
  })
  const rootPid = child.pid
  const rootIdentity = readProcessIdentity(rootPid)
  const trackedIdentities = new Map()
  if (rootPid && rootIdentity) {
    trackedIdentities.set(rootPid, rootIdentity)
    recordPid(pidLog, { label, kind: 'app', pid: rootPid, identity: rootIdentity })
  }

  const snapshotTreeIdentities = () => {
    for (const pid of safeDescendants(rootPid)) {
      if (!trackedIdentities.has(pid)) {
        const id = readProcessIdentity(pid)
        if (id) {
          trackedIdentities.set(pid, id)
          recordPid(pidLog, { label, kind: 'child', pid, identity: id })
        }
      }
    }
  }

  let mainClient = null
  let rendererClient = null
  let closed = false

  const close = async ({ graceful = true } = {}) => {
    if (closed) {
      return
    }
    closed = true
    snapshotTreeIdentities()
    if (graceful && mainClient) {
      try {
        await mainClient.evalJson(
          `(() => { try { const e = process.mainModule?.require?.('electron') ?? require('electron'); e.app.quit(); return true } catch { return false } })()`,
          { timeoutMs: 5_000 }
        )
      } catch {}
    }
    mainClient?.close()
    rendererClient?.close()

    const deadline = Date.now() + (graceful ? 12_000 : 1_000)
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }

    snapshotTreeIdentities()
    // Stop verified children first (crashpad handler, GPU, renderers), then root app PID.
    for (const [pid, identity] of [...trackedIdentities.entries()].toReversed()) {
      if (killIfSameIdentity(pid, identity, 'SIGTERM')) {
        recordPid(pidLog, { label, kind: 'sigterm', pid })
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 800))
    for (const [pid, identity] of [...trackedIdentities.entries()].toReversed()) {
      if (killIfSameIdentity(pid, identity, 'SIGKILL')) {
        recordPid(pidLog, { label, kind: 'sigkill', pid })
      }
    }
    const daemons = readDaemonPids(userDataDir)
    if (daemons.length > 0) {
      await stopCopyDaemons(userDataDir).catch(() => {})
      recordPid(pidLog, { label, kind: 'daemons-stopped', pids: daemons })
    }
  }

  const closeWithQuitCapture = async ({
    outDir,
    captureProfile = true,
    quitTimeoutMs = 25_000
  }) => {
    if (closed) {
      return { durationMs: 0, mainMetrics: null, mainProfilePath: null, quitTimedOut: false }
    }
    closed = true
    snapshotTreeIdentities()
    const metricsFile = path.join(outDir, 'quit-metrics.json')
    const profileFile = path.join(outDir, 'profiles', 'quit-main.cpuprofile')
    fs.mkdirSync(path.dirname(profileFile), { recursive: true })
    fs.rmSync(metricsFile, { force: true })
    fs.rmSync(profileFile, { force: true })

    let triggered = false
    const quitStartedAt = Date.now()
    if (mainClient) {
      try {
        triggered = await mainClient.evalJson(
          `(() => {
            const electron = process.mainModule?.require?.('electron') ?? require('electron');
            const fs = process.getBuiltinModule('node:fs');
            const inspector = process.getBuiltinModule('node:inspector');
            const metricsPath = ${JSON.stringify(metricsFile)};
            const profilePath = ${JSON.stringify(profileFile)};
            const wantProfile = ${JSON.stringify(Boolean(captureProfile))};
            let sess = null;
            if (wantProfile) {
              try {
                sess = new inspector.Session();
                sess.connect();
                sess.post('Profiler.enable');
                sess.post('Profiler.setSamplingInterval', { interval: 500 });
                sess.post('Profiler.start');
              } catch { sess = null; }
            }
            // Reset after Profiler.start so V8 profiler init does not count as a quit stall.
            globalThis.__largeProfileMainProbe?.reset?.();
            let willQuitPasses = 0;
            let captured = false;
            const captureNow = () => {
              if (captured) return;
              captured = true;
              try {
                const snap = globalThis.__largeProfileMainProbe?.snapshot?.() ?? null;
                fs.writeFileSync(metricsPath, JSON.stringify({ capturedAt: Date.now(), snap }));
              } catch {}
              if (sess) {
                try {
                  sess.post('Profiler.stop', (err, res) => {
                    if (!err && res?.profile) {
                      try { fs.writeFileSync(profilePath, JSON.stringify(res.profile)); } catch {}
                    }
                  });
                  sess.disconnect();
                } catch {}
              }
            };
            electron.app.on('will-quit', () => {
              willQuitPasses += 1;
              if (willQuitPasses >= 2) {
                captureNow();
              }
            });
            process.once('exit', captureNow);
            setImmediate(() => {
              try { electron.app.quit(); } catch {}
            });
            return true;
          })()`,
          { timeoutMs: 8_000 }
        )
      } catch {}
    }
    mainClient?.close()
    rendererClient?.close()

    const deadline = Date.now() + quitTimeoutMs
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const durationMs = Date.now() - quitStartedAt
    const quitTimedOut = child.exitCode === null && child.signalCode === null

    snapshotTreeIdentities()
    for (const [pid, identity] of [...trackedIdentities.entries()].toReversed()) {
      if (killIfSameIdentity(pid, identity, 'SIGTERM')) {
        recordPid(pidLog, { label, kind: 'sigterm', pid })
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 600))
    for (const [pid, identity] of [...trackedIdentities.entries()].toReversed()) {
      if (killIfSameIdentity(pid, identity, 'SIGKILL')) {
        recordPid(pidLog, { label, kind: 'sigkill', pid })
      }
    }
    const daemons = readDaemonPids(userDataDir)
    if (daemons.length > 0) {
      await stopCopyDaemons(userDataDir).catch(() => {})
      recordPid(pidLog, { label, kind: 'daemons-stopped', pids: daemons })
    }

    let mainMetrics = null
    if (fs.existsSync(metricsFile)) {
      try {
        mainMetrics = JSON.parse(fs.readFileSync(metricsFile, 'utf8'))?.snap ?? null
      } catch {}
      fs.rmSync(metricsFile, { force: true })
    }
    return {
      triggered: Boolean(triggered),
      durationMs,
      exitCode: child.exitCode,
      quitTimedOut,
      mainMetrics,
      mainProfilePath: fs.existsSync(profileFile) ? profileFile : null
    }
  }

  try {
    const inspectTarget = await waitForTarget(inspectPort, (t) => t.type === 'node', {
      timeoutMs: bootTimeoutMs
    })
    mainClient = await CdpClient.connect(inspectTarget.webSocketDebuggerUrl)
    // Start CPU profiler before installing telemetry probe so Profiler.start is excluded from boot stalls.
    let bootProfileStarted = false
    if (captureBootProfile) {
      await mainClient
        .startCpuProfile(500)
        .then(() => {
          bootProfileStarted = true
        })
        .catch(() => {})
    }
    await installMainTelemetryProbe(mainClient).catch(() => {})

    const rendererTarget = await waitForTarget(
      cdpPort,
      (t) =>
        t.type === 'page' &&
        typeof t.url === 'string' &&
        !t.url.startsWith('devtools://') &&
        (t.url.includes('index.html') ||
          t.url.includes('localhost') ||
          t.url.startsWith('file://')),
      { timeoutMs: bootTimeoutMs }
    )
    const targetsReadyMs = Date.now() - launchedAt
    snapshotTreeIdentities()

    rendererClient = await CdpClient.connect(rendererTarget.webSocketDebuggerUrl)

    // Wait for renderer store hydration + first paint.
    const storeDeadline = Date.now() + bootTimeoutMs
    let sessionReadyMs = null
    while (Date.now() < storeDeadline) {
      const status = await rendererClient
        .evalJson(
          `(() => {
            const s = window.__store?.getState?.();
            if (!s) return { hasStore: false };
            return {
              hasStore: true,
              repos: Array.isArray(s.repos) ? s.repos.length : 0,
              worktrees: Object.values(s.worktreesByRepo ?? {}).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0),
              sessionHydrated: Boolean(s.sessionHydrated ?? s.hasHydratedSession ?? s.activeWorktreeId !== undefined),
              activeWorktreeId: s.activeWorktreeId ?? null,
              hasRoot: Boolean(document.querySelector('#root')?.childElementCount)
            };
          })()`,
          { timeoutMs: 10_000 }
        )
        .catch(() => ({ hasStore: false }))
      if (
        status?.hasStore &&
        status?.hasRoot &&
        (status.repos > 0 || Date.now() - launchedAt > 8_000)
      ) {
        sessionReadyMs = Date.now() - launchedAt
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    if (sessionReadyMs === null) {
      throw new Error(`Renderer store did not become ready within ${bootTimeoutMs}ms`)
    }
    // Snapshot main metrics before Profiler.stop so V8 serialization does not register as a boot stall.
    const bootMainMetrics = await mainClient
      .evalJson('globalThis.__largeProfileMainProbe.snapshot()')
      .catch(() => null)
    const bootMainProfile = bootProfileStarted
      ? await mainClient.stopCpuProfile().catch(() => null)
      : null
    snapshotTreeIdentities()

    return {
      cdpPort,
      inspectPort,
      rootPid,
      mainClient,
      rendererClient,
      rendererTarget,
      launchedAt,
      targetsReadyMs,
      sessionReadyMs,
      bootMainMetrics,
      bootMainProfile,
      snapshotTreeIdentities,
      close,
      closeWithQuitCapture
    }
  } catch (error) {
    await close({ graceful: false })
    throw error
  }
}

export { installMainTelemetryProbe, installRendererTelemetryProbe }

/** Kills a process by verified PID & identity if still alive (used for cleanup). */
export function verifyNoStrayPids(pidLog) {
  if (!pidLog || !fs.existsSync(pidLog)) {
    return { recorded: 0, alive: [] }
  }
  const idByPid = new Map()
  for (const line of fs.readFileSync(pidLog, 'utf8').split('\n').filter(Boolean)) {
    try {
      const entry = JSON.parse(line)
      if (entry.pid && entry.identity) {
        idByPid.set(entry.pid, entry.identity)
      }
    } catch {}
  }
  const alive = []
  for (const [pid, expected] of idByPid) {
    const cur = readProcessIdentity(pid)
    if (cur && cur === expected) {
      alive.push(pid)
    }
  }
  return { recorded: idByPid.size, alive }
}

export function gitExec(cwd, args) {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}
