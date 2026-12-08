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
  bootTimeoutMs = 120_000
}) {
  const outMain = path.join(REPO_ROOT, 'out', 'main', 'index.js')
  if (!fs.existsSync(outMain)) {
    throw new Error(`Missing built app at ${outMain}. Build with electron-vite --mode e2e first.`)
  }
  // Fail before spawning Electron if env isolation would touch real user hooks or profile.
  const launchEnv = prepareIsolatedAppEnv(userDataDir, extraEnv, { sandboxHome })
  const executablePath = createRequire(path.join(REPO_ROOT, 'package.json'))('electron')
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
    REPO_ROOT,
    ...(process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [])
  ]

  const launchedAt = Date.now()
  // stdio:'ignore' prevents crashpad-handler/daemon inherited pipes from keeping Node alive.
  const child = spawn(executablePath, args, {
    cwd: REPO_ROOT,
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

  try {
    const [inspectTarget, rendererTarget] = await Promise.all([
      waitForTarget(inspectPort, (t) => t.type === 'node', { timeoutMs: bootTimeoutMs }),
      waitForTarget(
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
    ])
    const targetsReadyMs = Date.now() - launchedAt
    snapshotTreeIdentities()

    mainClient = await CdpClient.connect(inspectTarget.webSocketDebuggerUrl)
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
    snapshotTreeIdentities()

    return {
      cdpPort,
      inspectPort,
      rootPid,
      mainClient,
      rendererClient,
      launchedAt,
      targetsReadyMs,
      sessionReadyMs,
      snapshotTreeIdentities,
      close
    }
  } catch (error) {
    await close({ graceful: false })
    throw error
  }
}

/** Installs a lightweight main-process telemetry probe via the Node inspector. */
export async function installMainTelemetryProbe(mainClient) {
  return mainClient.evalJson(`(() => {
    if (globalThis.__largeProfileMainProbe) return 'already-installed';
    const perfHooks = process.getBuiltinModule('node:perf_hooks');
    const v8 = process.getBuiltinModule('node:v8');
    const fs = process.getBuiltinModule('node:fs');
    const state = {
      delay: perfHooks.monitorEventLoopDelay({ resolution: 10 }),
      stalls50: 0,
      stalls100: 0,
      stalls500: 0,
      maxGapMs: 0,
      totalStalledMs: 0,
      cpuStart: process.cpuUsage(),
      wallStart: performance.now(),
      ipcOut: new Map(),
      ipcIn: new Map(),
      fsWriteBytes: 0,
      fsWriteCalls: 0,
      layoutCommits: 0,
      fallbackBaseline: null
    };
    state.delay.enable();
    const TICK = 50;
    let expected = performance.now() + TICK;
    const ticker = setInterval(() => {
      const now = performance.now();
      const late = now - expected;
      expected = now + TICK;
      if (late > 50) {
        state.stalls50 += 1;
        state.totalStalledMs += late;
      }
      if (late > 100) state.stalls100 += 1;
      if (late > 500) state.stalls500 += 1;
      if (late > state.maxGapMs) state.maxGapMs = late;
    }, TICK);
    ticker.unref?.();

    const bump = (map, ch, bytes) => {
      const row = map.get(ch) ?? { n: 0, bytes: 0 };
      row.n += 1;
      row.bytes += bytes;
      map.set(ch, row);
    };

    try {
      const electron = process.mainModule?.require?.('electron') ?? require('electron');
      const { app, ipcMain, webContents } = electron;
      const wrapContents = (wc) => {
        if (!wc || wc.__lpWrapped) return;
        wc.__lpWrapped = true;
        const origSend = wc.send.bind(wc);
        wc.send = (ch, ...args) => {
          let bytes = 0;
          try { bytes = JSON.stringify(args)?.length ?? 0 } catch {}
          bump(state.ipcOut, ch, bytes);
          return origSend(ch, ...args);
        };
        const onIn = (_ev, ch, ...args) => {
          let bytes = 0;
          try { bytes = JSON.stringify(args)?.length ?? 0 } catch {}
          bump(state.ipcIn, ch, bytes);
        };
        wc.on('ipc-message', onIn);
        wc.on('ipc-message-sync', onIn);
      };
      for (const wc of webContents.getAllWebContents()) wrapContents(wc);
      app.on('web-contents-created', (_ev, wc) => wrapContents(wc));
      const handlers = ipcMain._invokeHandlers;
      if (handlers instanceof Map) {
        const wrapH = (ch, fn) => {
          if (fn.__lpWrapped) return fn;
          const wrapped = (ev, ...args) => {
            let bytes = 0;
            try { bytes = JSON.stringify(args)?.length ?? 0 } catch {}
            bump(state.ipcIn, ch, bytes);
            return fn(ev, ...args);
          };
          wrapped.__lpWrapped = true;
          return wrapped;
        };
        for (const [ch, fn] of handlers) handlers.set(ch, wrapH(ch, fn));
        const origSet = handlers.set.bind(handlers);
        handlers.set = (ch, fn) => origSet(ch, wrapH(ch, fn));
      }
    } catch {}

    globalThis.__largeProfileMainProbe = {
      reset() {
        state.stalls50 = 0;
        state.stalls100 = 0;
        state.stalls500 = 0;
        state.maxGapMs = 0;
        state.totalStalledMs = 0;
        state.delay.reset();
        state.cpuStart = process.cpuUsage();
        state.wallStart = performance.now();
        state.ipcOut.clear();
        state.ipcIn.clear();
        state.fallbackBaseline = globalThis.__orcaLayoutFallbacks?.snapshot?.() ?? null;
      },
      snapshot() {
        const wallMs = Math.max(1, performance.now() - state.wallStart);
        const cpu = process.cpuUsage(state.cpuStart);
        const cpuMs = (cpu.user + cpu.system) / 1000;
        const mem = process.memoryUsage();
        const heapStats = v8.getHeapStatistics();
        const spaces = Object.fromEntries(
          v8.getHeapSpaceStatistics().map((s) => [s.space_name, Math.round(s.space_used_size / 1048576)])
        );
        const top = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 15));
        const sum = (m, k) => [...m.values()].reduce((a, r) => a + r[k], 0);
        const fb = globalThis.__orcaLayoutFallbacks;
        const layoutFallbacks = fb ? fb.diff(state.fallbackBaseline) : {};
        const layoutFallbackTotal = Object.values(layoutFallbacks).reduce((a, n) => a + n, 0);
        return {
          wallMs: Math.round(wallMs),
          mainCpuMs: Math.round(cpuMs),
          mainCpuPct: Math.round((cpuMs / wallMs) * 1000) / 10,
          stalls50: state.stalls50,
          stalls100: state.stalls100,
          stalls500: state.stalls500,
          maxGapMs: Math.round(state.maxGapMs),
          totalStalledMs: Math.round(state.totalStalledMs),
          loopDelayP50Ms: Math.round(state.delay.percentile(50) / 1e6),
          loopDelayP99Ms: Math.round(state.delay.percentile(99) / 1e6),
          heapUsedMb: Math.round(mem.heapUsed / 1048576),
          heapTotalMb: Math.round(mem.heapTotal / 1048576),
          externalMb: Math.round(mem.external / 1048576),
          rssMb: Math.round(mem.rss / 1048576),
          oldSpaceMb: spaces.old_space ?? null,
          largeObjectMb: spaces.large_object_space ?? null,
          heapLimitMb: Math.round(heapStats.heap_size_limit / 1048576),
          ipcOutCount: sum(state.ipcOut, 'n'),
          ipcOutBytes: sum(state.ipcOut, 'bytes'),
          ipcInCount: sum(state.ipcIn, 'n'),
          ipcInBytes: sum(state.ipcIn, 'bytes'),
          topIpcOut: top(state.ipcOut),
          topIpcIn: top(state.ipcIn),
          layoutFallbackTotal,
          layoutFallbacks
        };
      }
    };
    return 'installed';
  })()`)
}

/** Installs renderer long-task, long-frame, and Performance.getMetrics probes over CDP. */
export async function installRendererTelemetryProbe(rendererClient) {
  await rendererClient.send('Performance.enable')
  await rendererClient.evalJson(`(() => {
    if (globalThis.__largeProfileRendererProbe) return 'already-installed';
    const state = {
      longTasks: 0,
      longTaskMs: 0,
      longTaskMaxMs: 0,
      longFrames50: 0,
      longFrames100: 0,
      maxFrameMs: 0,
      frameCount: 0,
      rafId: null,
      lastFrameAt: 0,
      fallbackBaseline: null
    };
    const ltObs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        state.longTasks += 1;
        state.longTaskMs += e.duration;
        if (e.duration > state.longTaskMaxMs) state.longTaskMaxMs = e.duration;
      }
    });
    ltObs.observe({ type: 'longtask', buffered: false });

    const tick = (ts) => {
      if (state.lastFrameAt > 0) {
        const dt = ts - state.lastFrameAt;
        if (dt > 50) state.longFrames50 += 1;
        if (dt > 100) state.longFrames100 += 1;
        if (dt > state.maxFrameMs) state.maxFrameMs = dt;
      }
      state.lastFrameAt = ts;
      state.frameCount += 1;
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);

    globalThis.__largeProfileRendererProbe = {
      reset() {
        state.longTasks = 0;
        state.longTaskMs = 0;
        state.longTaskMaxMs = 0;
        state.longFrames50 = 0;
        state.longFrames100 = 0;
        state.maxFrameMs = 0;
        state.frameCount = 0;
        state.lastFrameAt = 0;
        state.fallbackBaseline = globalThis.__orcaLayoutFallbacks?.snapshot?.() ?? null;
      },
      snapshot() {
        const fb = globalThis.__orcaLayoutFallbacks;
        const layoutFallbacks = fb ? fb.diff(state.fallbackBaseline) : {};
        const layoutFallbackTotal = Object.values(layoutFallbacks).reduce((a, n) => a + n, 0);
        return {
          longTasks: state.longTasks,
          longTaskMs: Math.round(state.longTaskMs),
          longTaskMaxMs: Math.round(state.longTaskMaxMs),
          longFrames50: state.longFrames50,
          longFrames100: state.longFrames100,
          maxFrameMs: Math.round(state.maxFrameMs),
          frameCount: state.frameCount,
          layoutFallbackTotal,
          layoutFallbacks
        };
      }
    };
    return 'installed';
  })()`)

  const readMetrics = async () => {
    const [{ metrics }, heap] = await Promise.all([
      rendererClient.send('Performance.getMetrics'),
      rendererClient.send('Runtime.getHeapUsage')
    ])
    const map = new Map(metrics.map((m) => [m.name, m.value]))
    return {
      taskDurationMs: (map.get('TaskDuration') ?? 0) * 1000,
      scriptDurationMs: (map.get('ScriptDuration') ?? 0) * 1000,
      layoutDurationMs: (map.get('LayoutDuration') ?? 0) * 1000,
      recalcStyleDurationMs: (map.get('RecalcStyleDuration') ?? 0) * 1000,
      nodes: map.get('Nodes') ?? 0,
      jsEventListeners: map.get('JSEventListeners') ?? 0,
      heapUsedMb: Math.round((heap.usedSize ?? 0) / 1048576),
      heapTotalMb: Math.round((heap.totalSize ?? 0) / 1048576)
    }
  }

  let base = await readMetrics()
  let wallStart = Date.now()
  return {
    async reset() {
      await rendererClient.evalJson('globalThis.__largeProfileRendererProbe.reset()')
      base = await readMetrics()
      wallStart = Date.now()
    },
    async snapshot() {
      const [counters, now] = await Promise.all([
        rendererClient.evalJson('globalThis.__largeProfileRendererProbe.snapshot()'),
        readMetrics()
      ])
      const wallMs = Math.max(1, Date.now() - wallStart)
      const taskDurationMs = Math.max(0, Math.round(now.taskDurationMs - base.taskDurationMs))
      return {
        ...counters,
        wallMs,
        taskDurationMs,
        rendererBusyPct: Math.round((taskDurationMs / wallMs) * 1000) / 10,
        scriptDurationMs: Math.max(0, Math.round(now.scriptDurationMs - base.scriptDurationMs)),
        layoutDurationMs: Math.max(0, Math.round(now.layoutDurationMs - base.layoutDurationMs)),
        recalcStyleDurationMs: Math.max(
          0,
          Math.round(now.recalcStyleDurationMs - base.recalcStyleDurationMs)
        ),
        domNodes: now.nodes,
        jsEventListeners: now.jsEventListeners,
        heapUsedMb: now.heapUsedMb,
        heapTotalMb: now.heapTotalMb
      }
    }
  }
}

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
