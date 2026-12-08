#!/usr/bin/env node
// Large-profile perf measurement rig for Orca (multiwindow / ORCA_LAYOUT_OWNER=main or window).
// Runs in a hidden test app copy on an APFS-cloned copy of a generated large profile, with hard
// timeouts and verified PID cleanup. Captures main & renderer busy time, event-loop stalls,
// long tasks/frames, heap, RSS, IPC volume, disk writes, and V8 CPU profiles across all scenarios.
import fs from 'node:fs'
import path from 'node:path'
import {
  copyProfile,
  installMainTelemetryProbe,
  installRendererTelemetryProbe,
  launchHiddenOrca,
  measureProfileDiskBytes,
  REPO_ROOT,
  sampleProcessTreeMemoryMb,
  verifyNoStrayPids
} from './app-harness.mjs'
import { summarizeCpuProfile, writeCpuProfile } from './cdp-client.mjs'
import { decodeCpuProfile } from './decode-cpuprofile.mjs'
import {
  runScenarioPaneSleepWake,
  runScenarioPopoutRoundtrip,
  runScenarioRemoteReconnect,
  runScenarioSidebarInteract,
  runScenarioTabLifecycle,
  runScenarioWorkspaceSwitch,
  runScenarioWorktreeRefresh,
  waitForLocalWorktrees
} from './rig-scenarios.mjs'
import {
  runScenarioAgentResumeWave,
  runScenarioPaneSplitCloseReorder,
  runScenarioRapidWorkspaceSwitch
} from './rig-scenarios-extended.mjs'
import {
  cleanupBulkWorktreeDelete,
  prepareBulkWorktreeDelete,
  runScenarioBulkWorktreeDelete,
  runScenarioPairedClientSnapshot,
  runScenarioPairedHostUpdates,
  runScenarioRepoRemoval,
  runScenarioSshAllReconnect,
  runScenarioSystemSleepWake
} from './rig-scenarios-system.mjs'
import {
  installAgentStubOverrides,
  makePerRunTempDir,
  safeResetGeneratedDir
} from './rig-safety.mjs'

const ALL_SCENARIOS = [
  'cold-start',
  'idle-minute',
  'workspace-switch',
  'rapid-workspace-switch',
  'tab-lifecycle',
  'pane-split-close-reorder',
  'sidebar-interact',
  'worktree-refresh',
  'pane-sleep-wake',
  'agent-resume-wave',
  'popout-roundtrip',
  'remote-reconnect',
  'ssh-all-reconnect',
  'system-sleep-wake',
  'paired-client-snapshot',
  'paired-host-updates',
  'quit',
  'warm-relaunch',
  'bulk-worktree-delete',
  'repo-removal'
]

function parseArgs(argv) {
  const opts = {
    seed: '',
    out: makePerRunTempDir('orca-large-profile-run'),
    scenarios: [...ALL_SCENARIOS],
    idleSec: 60,
    timeoutSec: 480,
    cpuProfile: true,
    keepCopy: false,
    layoutOwner: 'main',
    appRoot: REPO_ROOT
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => argv[++i]
    if (arg === '--seed') {
      opts.seed = path.resolve(next())
    } else if (arg === '--out') {
      opts.out = path.resolve(next())
    } else if (arg === '--scenarios') {
      const raw = next()
      opts.scenarios = raw === 'all' ? [...ALL_SCENARIOS] : raw.split(',').filter(Boolean)
    } else if (arg === '--idle-sec') {
      opts.idleSec = Number(next())
    } else if (arg === '--timeout-sec') {
      opts.timeoutSec = Number(next())
    } else if (arg === '--no-cpu-profile') {
      opts.cpuProfile = false
    } else if (arg === '--keep-copy') {
      opts.keepCopy = true
    } else if (arg === '--layout-owner') {
      opts.layoutOwner = next() === 'window' ? 'window' : 'main'
    } else if (arg === '--app-root') {
      opts.appRoot = path.resolve(next())
    }
  }
  return opts
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function summarizeDecodedProfile(profile) {
  if (!profile) {
    return null
  }
  try {
    return decodeCpuProfile(profile, { topN: 15 })
  } catch {
    return summarizeCpuProfile(profile, { topN: 15 })
  }
}

function diffDiskBytes(before, after) {
  let totalDelta = 0
  const byFile = {}
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) {
    const delta = (after[key] ?? 0) - (before[key] ?? 0)
    if (delta !== 0) {
      byFile[key] = delta
      if (delta > 0) {
        totalDelta += delta
      }
    }
  }
  return { totalGrowthBytes: totalDelta, totalGrowthKb: Math.round(totalDelta / 1024), byFile }
}

async function measureWindow({
  name,
  app,
  rendererProbe,
  userDataDir,
  outDir,
  captureProfile,
  fn
}) {
  // Start CPU profilers before resetting probes so Profiler.start overhead is excluded from stalls.
  if (captureProfile) {
    await Promise.all([
      app.mainClient.startCpuProfile(500).catch(() => {}),
      app.rendererClient.startCpuProfile(500).catch(() => {})
    ])
  }

  await app.mainClient.evalJson('globalThis.__largeProfileMainProbe.reset()')
  await rendererProbe.reset()
  const diskBefore = measureProfileDiskBytes(userDataDir)
  const memBefore = sampleProcessTreeMemoryMb(app.rootPid)

  const startedAt = Date.now()
  let actionResult = null
  let actionError = null
  try {
    actionResult = await fn()
  } catch (error) {
    actionError = error instanceof Error ? error.message : String(error)
  }
  const durationMs = Date.now() - startedAt

  // Snapshot telemetry before Profiler.stop so V8 profile serialization does not register as a stall.
  const [mainMetrics, rendererMetrics] = await Promise.all([
    app.mainClient.evalJson('globalThis.__largeProfileMainProbe.snapshot()'),
    rendererProbe.snapshot()
  ])
  const diskAfter = measureProfileDiskBytes(userDataDir)
  const memAfter = sampleProcessTreeMemoryMb(app.rootPid)

  let mainProfileSummary = null
  let rendererProfileSummary = null
  if (captureProfile) {
    const [mainProf, rendProf] = await Promise.all([
      app.mainClient.stopCpuProfile().catch(() => null),
      app.rendererClient.stopCpuProfile().catch(() => null)
    ])
    if (mainProf) {
      writeCpuProfile(path.join(outDir, 'profiles', `${name}-main.cpuprofile`), mainProf)
      mainProfileSummary = summarizeDecodedProfile(mainProf)
    }
    if (rendProf) {
      writeCpuProfile(path.join(outDir, 'profiles', `${name}-renderer.cpuprofile`), rendProf)
      rendererProfileSummary = summarizeDecodedProfile(rendProf)
    }
  }

  return {
    name,
    durationMs,
    actionResult,
    actionError,
    main: mainMetrics,
    renderer: rendererMetrics,
    treeMemory: { before: memBefore, after: memAfter },
    disk: diffDiskBytes(diskBefore, diskAfter),
    profiles: {
      main: mainProfileSummary,
      renderer: rendererProfileSummary
    }
  }
}

function formatMarkdownSummary(report) {
  const lines = [
    '# Large-Profile Perf Rig Results',
    '',
    `- **Captured**: ${report.capturedAt}`,
    `- **Layout Owner**: \`${report.layoutOwner ?? 'main'}\``,
    `- **Seed**: \`${report.seedDir}\` (${report.seedReceipt?.config?.totalWorktrees ?? '?'} worktrees, ${report.seedReceipt?.config?.repos ?? '?'} repos, ${report.seedReceipt?.config?.totalPartitions ?? '?'} partitions)`,
    `- **Cold start**: targetsReady=${report.coldStart?.targetsReadyMs ?? '?'}ms, sessionReady=${report.coldStart?.sessionReadyMs ?? '?'}ms`,
    '',
    '| Scenario | Wall (ms) | Main CPU (ms / %) | Main Stalls (>100 / >500ms / max) | Loop p99 (ms) | Rend Busy (ms / %) | Long Tasks (n / max) | Frames >50ms | Main Heap / Tree RSS (MB) | IPC Out / In | Fallbacks (main / rend) | Disk Growth (KB) |',
    '|---|---:|---:|---|---:|---:|---|---:|---:|---|---|---:|'
  ]
  for (const s of report.scenarios) {
    const m = s.main ?? {}
    const r = s.renderer ?? {}
    lines.push(
      `| ${s.name} | ${s.durationMs} | ${m.mainCpuMs ?? '?'} (${m.mainCpuPct ?? '?'}%) | ${m.stalls100 ?? 0} / ${m.stalls500 ?? 0} / ${m.maxGapMs ?? 0}ms | ${m.loopDelayP99Ms ?? '?'} | ${r.taskDurationMs ?? '?'} (${r.rendererBusyPct ?? '?'}%) | ${r.longTasks ?? 0} / ${r.longTaskMaxMs ?? 0}ms | ${r.longFrames50 ?? 0} | ${m.heapUsedMb ?? '?'} / ${s.treeMemory?.after?.rssMb ?? '?'} | ${m.ipcOutCount ?? 0} / ${m.ipcInCount ?? 0} | ${m.layoutFallbackTotal ?? 0} / ${r.layoutFallbackTotal ?? 0} | ${s.disk?.totalGrowthKb ?? 0} |`
    )
  }
  lines.push('', '## Layout Fallback Counters', '')
  for (const s of report.scenarios) {
    const mainEntries = Object.entries(s.main?.layoutFallbacks ?? {}).sort((a, b) => b[1] - a[1])
    const rendEntries = Object.entries(s.renderer?.layoutFallbacks ?? {}).sort(
      (a, b) => b[1] - a[1]
    )
    if (mainEntries.length === 0 && rendEntries.length === 0) {
      lines.push(`- **${s.name}**: none (0 main, 0 renderer)`)
      continue
    }
    const fmt = (entries) =>
      entries.length === 0 ? 'none' : entries.map(([name, count]) => `${name}=${count}`).join(', ')
    lines.push(`- **${s.name}**: main=[${fmt(mainEntries)}] renderer=[${fmt(rendEntries)}]`)
  }
  lines.push('', '## Top Hot Functions (V8 CPU Profiles)', '')
  const pushTopSelf = (heading, prof) => {
    if (!prof?.topSelf?.length) {
      return
    }
    lines.push(`### ${heading} (active ${prof.activeMs}ms, GC ${prof.gcMs}ms)`, '```text')
    for (const f of prof.topSelf.slice(0, 8)) {
      lines.push(
        `  self ${String(f.ms).padStart(7)}ms (${String(f.pctActive).padStart(5)}%)  ${f.fn}`
      )
    }
    lines.push('```')
  }
  for (const s of report.scenarios) {
    pushTopSelf(`${s.name} — Main`, s.profiles?.main)
    pushTopSelf(`${s.name} — Renderer`, s.profiles?.renderer)
  }
  return `${lines.join('\n')}\n`
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  let app = null
  let rendererProbe = null
  const hardTimeout = setTimeout(() => {
    console.error(`[rig] Hard overall timeout (${opts.timeoutSec}s) exceeded`)
    const forceExit = setTimeout(() => process.exit(124), 5_000)
    forceExit.unref?.()
    const teardown = app ? app.close({ graceful: false }).catch(() => {}) : Promise.resolve()
    void teardown.finally(() => {
      try {
        cleanupBulkWorktreeDelete({ outDir: opts.out })
      } catch {}
      process.exit(124)
    })
  }, opts.timeoutSec * 1000)
  hardTimeout.unref?.()

  if (!opts.seed) {
    throw new Error(
      'Missing required --seed <dir>. Each generator run writes to its own per-run seed path; run generate-large-profile.mjs first and pass its seed path via --seed.'
    )
  }
  if (!fs.existsSync(opts.seed)) {
    throw new Error(`Seed directory not found: ${opts.seed}. Run generate-large-profile.mjs first.`)
  }
  const seedReceipt = fs.existsSync(path.join(opts.seed, '.large-profile-seed.json'))
    ? JSON.parse(fs.readFileSync(path.join(opts.seed, '.large-profile-seed.json'), 'utf8'))
    : null

  fs.mkdirSync(opts.out, { recursive: true })
  const runCopyDir = path.join(opts.out, 'profile-copy')
  const sandboxHome = path.join(opts.out, 'sandbox-home')
  const pidLog = path.join(opts.out, 'pids.ndjson')

  if (fs.existsSync(runCopyDir)) {
    safeResetGeneratedDir(
      runCopyDir,
      ['.orca-large-profile-seed-marker', '.large-profile-seed.json'],
      { label: 'profile-copy' }
    )
    fs.rmSync(runCopyDir, { recursive: true, force: true })
  }
  console.log(`[rig] Cloning seed profile to ${runCopyDir}...`)
  copyProfile(opts.seed, runCopyDir)
  const stubInfo = installAgentStubOverrides(runCopyDir, sandboxHome)
  console.log(
    `[rig] Installed agent stub overrides (${stubInfo.stubPath}; json=${stubInfo.patchedJson}, dbs=${stubInfo.patchedDbs.length})`
  )

  const launchOpts = (label) => ({
    userDataDir: runCopyDir,
    sandboxHome,
    pidLog,
    label,
    appRoot: opts.appRoot,
    extraEnv: { ORCA_LAYOUT_OWNER: opts.layoutOwner },
    captureBootProfile: opts.cpuProfile,
    bootTimeoutMs: 120_000
  })

  const diskBeforeBoot = measureProfileDiskBytes(runCopyDir)
  let coldStartMeta = null
  const results = []

  const bootFreshApp = async (label) => {
    console.log(
      `[rig] Launching hidden test copy (${label}, ORCA_LAYOUT_OWNER=${opts.layoutOwner}, ORCA_BACKGROUND_LAUNCH=1)...`
    )
    app = await launchHiddenOrca(launchOpts(label))
    console.log(
      `[rig] Boot ready (${label}): targetsReady=${app.targetsReadyMs}ms, sessionReady=${app.sessionReadyMs}ms`
    )
    await installMainTelemetryProbe(app.mainClient)
    rendererProbe = await installRendererTelemetryProbe(app.rendererClient)
  }

  const waitForHydrationIfNeeded = async () => {
    if (opts.scenarios.some((s) => s !== 'cold-start' && s !== 'idle-minute')) {
      await waitForLocalWorktrees(app, 30_000)
    }
  }

  const captureBootResult = async (scenarioName, diskBefore) => {
    const mainMetrics =
      app.bootMainMetrics ??
      (await app.mainClient.evalJson('globalThis.__largeProfileMainProbe.snapshot()'))
    const rendMetrics = await rendererProbe.snapshot()
    const disk = diffDiskBytes(diskBefore, measureProfileDiskBytes(runCopyDir))
    const mem = sampleProcessTreeMemoryMb(app.rootPid)
    let mainProfileSummary = null
    if (opts.cpuProfile && app.bootMainProfile) {
      writeCpuProfile(
        path.join(opts.out, 'profiles', `${scenarioName}-main.cpuprofile`),
        app.bootMainProfile
      )
      mainProfileSummary = summarizeDecodedProfile(app.bootMainProfile)
    }
    return {
      name: scenarioName,
      durationMs: app.sessionReadyMs,
      actionResult: { targetsReadyMs: app.targetsReadyMs, sessionReadyMs: app.sessionReadyMs },
      actionError: null,
      main: mainMetrics,
      renderer: rendMetrics,
      treeMemory: { before: null, after: mem },
      disk,
      profiles: { main: mainProfileSummary, renderer: null }
    }
  }

  const logWindowResult = (scenarioName, res) => {
    console.log(
      `[rig]   ${scenarioName}: wall=${res.durationMs}ms mainCpu=${res.main.mainCpuMs}ms(${res.main.mainCpuPct}%) stalls100=${res.main.stalls100} maxGap=${res.main.maxGapMs}ms rendBusy=${res.renderer.taskDurationMs}ms(${res.renderer.rendererBusyPct}%) longTasks=${res.renderer.longTasks} fallbacks=${res.main.layoutFallbackTotal ?? 0}/${res.renderer.layoutFallbackTotal ?? 0} disk+=${res.disk.totalGrowthKb}KB`
    )
  }

  try {
    await bootFreshApp('rig-run')
    coldStartMeta = { targetsReadyMs: app.targetsReadyMs, sessionReadyMs: app.sessionReadyMs }
    const coldStartRes = await captureBootResult('cold-start', diskBeforeBoot)
    if (opts.scenarios.includes('cold-start')) {
      results.push(coldStartRes)
    }

    await sleep(3_000)
    await waitForHydrationIfNeeded()

    const buildScenarioRunners = () => ({
      'idle-minute': async () => {
        await sleep(opts.idleSec * 1000)
        return { idleSec: opts.idleSec }
      },
      'workspace-switch': () => runScenarioWorkspaceSwitch(app),
      'rapid-workspace-switch': () => runScenarioRapidWorkspaceSwitch(app),
      'tab-lifecycle': () => runScenarioTabLifecycle(app, { layoutOwner: opts.layoutOwner }),
      'pane-split-close-reorder': () =>
        runScenarioPaneSplitCloseReorder(app, { layoutOwner: opts.layoutOwner }),
      'sidebar-interact': () => runScenarioSidebarInteract(app),
      'worktree-refresh': () => runScenarioWorktreeRefresh(app),
      'pane-sleep-wake': () => runScenarioPaneSleepWake(app, { layoutOwner: opts.layoutOwner }),
      'agent-resume-wave': () => runScenarioAgentResumeWave(app, { layoutOwner: opts.layoutOwner }),
      'popout-roundtrip': () => runScenarioPopoutRoundtrip(app, { layoutOwner: opts.layoutOwner }),
      'remote-reconnect': () => runScenarioRemoteReconnect(app),
      'ssh-all-reconnect': () => runScenarioSshAllReconnect(app),
      'system-sleep-wake': () => runScenarioSystemSleepWake(app),
      'paired-client-snapshot': () =>
        runScenarioPairedClientSnapshot(app, { userDataDir: runCopyDir }),
      'paired-host-updates': () =>
        runScenarioPairedHostUpdates(app, {
          layoutOwner: opts.layoutOwner,
          userDataDir: runCopyDir
        }),
      'repo-removal': () => runScenarioRepoRemoval(app)
    })

    for (const name of opts.scenarios) {
      if (name === 'cold-start') {
        continue
      }

      if (name === 'quit') {
        if (!app) {
          await bootFreshApp('rig-pre-quit')
          await sleep(2_000)
        }
        console.log('[rig] Running scenario: quit...')
        // Ensure a tiny dirty state before quit so shutdown flush runs realistic persistence work.
        await app.rendererClient
          .evalJson(`(() => {
            const s = window.__store?.getState?.();
            const wts = Object.values(s?.worktreesByRepo ?? {}).flat().filter((w) => w && (!w.hostId || w.hostId === 'local'));
            const next = wts.find((w) => w.id !== s.activeWorktreeId);
            if (next) s.setActiveWorktree(next.id);
            return Boolean(next);
          })()`)
          .catch(() => {})
        await sleep(200)
        const diskBefore = measureProfileDiskBytes(runCopyDir)
        const memBefore = sampleProcessTreeMemoryMb(app.rootPid)
        const quitCap = await app.closeWithQuitCapture({
          outDir: opts.out,
          captureProfile: opts.cpuProfile
        })
        app = null
        rendererProbe = null
        const diskAfter = measureProfileDiskBytes(runCopyDir)
        let mainProfileSummary = null
        if (quitCap.mainProfilePath && fs.existsSync(quitCap.mainProfilePath)) {
          try {
            const prof = JSON.parse(fs.readFileSync(quitCap.mainProfilePath, 'utf8'))
            mainProfileSummary = summarizeDecodedProfile(prof)
          } catch {}
        }
        const res = {
          name: 'quit',
          durationMs: quitCap.durationMs,
          actionResult: {
            triggered: quitCap.triggered,
            exitCode: quitCap.exitCode,
            quitTimedOut: quitCap.quitTimedOut
          },
          actionError: quitCap.quitTimedOut ? 'quit timed out' : null,
          main: quitCap.mainMetrics ?? {},
          renderer: {},
          treeMemory: { before: memBefore, after: { processCount: 0, rssMb: 0 } },
          disk: diffDiskBytes(diskBefore, diskAfter),
          profiles: { main: mainProfileSummary, renderer: null }
        }
        results.push(res)
        console.log(
          `[rig]   quit: wall=${res.durationMs}ms mainCpu=${res.main.mainCpuMs ?? '?'}ms stalls100=${res.main.stalls100 ?? 0} maxGap=${res.main.maxGapMs ?? 0}ms disk+=${res.disk.totalGrowthKb}KB`
        )
        await sleep(500)
        continue
      }

      if (name === 'warm-relaunch') {
        console.log('[rig] Running scenario: warm-relaunch...')
        if (app) {
          await app.close({ graceful: true }).catch(() => {})
          app = null
          rendererProbe = null
          await sleep(500)
        }
        const diskBefore = measureProfileDiskBytes(runCopyDir)
        await bootFreshApp('rig-warm-relaunch')
        const res = await captureBootResult('warm-relaunch', diskBefore)
        results.push(res)
        console.log(
          `[rig]   warm-relaunch: wall=${res.durationMs}ms mainCpu=${res.main.mainCpuMs ?? '?'}ms stalls100=${res.main.stalls100 ?? 0} maxGap=${res.main.maxGapMs ?? 0}ms disk+=${res.disk.totalGrowthKb}KB`
        )
        await sleep(3_000)
        await waitForHydrationIfNeeded()
        continue
      }

      if (!app) {
        await bootFreshApp(`rig-resume-${name}`)
        await sleep(3_000)
        await waitForHydrationIfNeeded()
      }

      if (name === 'bulk-worktree-delete') {
        console.log('[rig] Preparing scratch repo for bulk-worktree-delete...')
        const prepared = await prepareBulkWorktreeDelete(app, { outDir: opts.out })
        console.log('[rig] Running scenario: bulk-worktree-delete...')
        try {
          const res = await measureWindow({
            name,
            app,
            rendererProbe,
            userDataDir: runCopyDir,
            outDir: opts.out,
            captureProfile: opts.cpuProfile,
            fn: () => runScenarioBulkWorktreeDelete(app, prepared)
          })
          results.push(res)
          logWindowResult(name, res)
        } finally {
          cleanupBulkWorktreeDelete({ outDir: opts.out })
        }
        await sleep(1_000)
        continue
      }

      const runner = buildScenarioRunners()[name]
      if (!runner) {
        console.warn(`[rig] Unknown scenario: ${name}`)
        continue
      }
      console.log(`[rig] Running scenario: ${name}...`)
      const res = await measureWindow({
        name,
        app,
        rendererProbe,
        userDataDir: runCopyDir,
        outDir: opts.out,
        captureProfile: opts.cpuProfile,
        fn: runner
      })
      results.push(res)
      logWindowResult(name, res)
      await sleep(1_000)
    }
  } finally {
    if (app) {
      await app.close({ graceful: true }).catch(() => {})
    }
    try {
      cleanupBulkWorktreeDelete({ outDir: opts.out })
    } catch {}
    const traceFile = path.join(runCopyDir, 'logs', 'main.trace.ndjson')
    if (fs.existsSync(traceFile)) {
      fs.copyFileSync(traceFile, path.join(opts.out, 'main.trace.ndjson'))
    }
    if (!opts.keepCopy) {
      fs.rmSync(runCopyDir, { recursive: true, force: true })
      fs.rmSync(sandboxHome, { recursive: true, force: true })
    }
  }

  const stray = verifyNoStrayPids(pidLog)
  const report = {
    capturedAt: new Date().toISOString(),
    layoutOwner: opts.layoutOwner,
    appRoot: opts.appRoot,
    seedDir: opts.seed,
    seedReceipt,
    coldStart: coldStartMeta,
    strayPidCheck: stray,
    scenarios: results
  }

  const jsonPath = path.join(opts.out, 'report.json')
  const mdPath = path.join(opts.out, 'summary.md')
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`)
  fs.writeFileSync(mdPath, formatMarkdownSummary(report))

  console.log(`[rig] Done. Report: ${jsonPath}`)
  console.log(`[rig] Summary: ${mdPath}`)
  console.log(`[rig] Stray PIDs: recorded=${stray.recorded} alive=${JSON.stringify(stray.alive)}`)
  if (stray.alive.length > 0) {
    process.exit(2)
  }
  process.exit(0)
}

main().catch((error) => {
  console.error('[rig] Failed:', error)
  process.exit(1)
})
