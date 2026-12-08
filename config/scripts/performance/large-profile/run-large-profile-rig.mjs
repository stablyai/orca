#!/usr/bin/env node
// Large-profile perf measurement rig for Orca (multiwindow / ORCA_LAYOUT_OWNER=main).
// Runs in a hidden test app copy on an APFS-cloned copy of a generated large profile, with hard
// timeouts and verified PID cleanup. Captures main & renderer busy time, event-loop stalls,
// long tasks/frames, heap, RSS, IPC volume, disk writes, and V8 CPU profiles across all 9 scenarios.
import fs from 'node:fs'
import path from 'node:path'
import {
  copyProfile,
  installMainTelemetryProbe,
  installRendererTelemetryProbe,
  launchHiddenOrca,
  measureProfileDiskBytes,
  sampleProcessTreeMemoryMb,
  verifyNoStrayPids
} from './app-harness.mjs'
import { summarizeCpuProfile, writeCpuProfile } from './cdp-client.mjs'
import {
  runScenarioPaneSleepWake,
  runScenarioPopoutRoundtrip,
  runScenarioRemoteReconnect,
  runScenarioSidebarInteract,
  runScenarioTabLifecycle,
  runScenarioWorkspaceSwitch,
  runScenarioWorktreeRefresh
} from './rig-scenarios.mjs'
import { makePerRunTempDir, safeResetGeneratedDir } from './rig-safety.mjs'

const ALL_SCENARIOS = [
  'cold-start',
  'idle-minute',
  'workspace-switch',
  'tab-lifecycle',
  'sidebar-interact',
  'worktree-refresh',
  'pane-sleep-wake',
  'popout-roundtrip',
  'remote-reconnect'
]

function parseArgs(argv) {
  const opts = {
    seed: '',
    out: makePerRunTempDir('orca-large-profile-run'),
    scenarios: [...ALL_SCENARIOS],
    idleSec: 60,
    timeoutSec: 300,
    cpuProfile: true,
    keepCopy: false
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
    }
  }
  return opts
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
  await app.mainClient.evalJson('globalThis.__largeProfileMainProbe.reset()')
  await rendererProbe.reset()
  const diskBefore = measureProfileDiskBytes(userDataDir)
  const memBefore = sampleProcessTreeMemoryMb(app.rootPid)

  if (captureProfile) {
    await Promise.all([
      app.mainClient.startCpuProfile(500).catch(() => {}),
      app.rendererClient.startCpuProfile(500).catch(() => {})
    ])
  }

  const startedAt = Date.now()
  let actionResult = null
  let actionError = null
  try {
    actionResult = await fn()
  } catch (error) {
    actionError = error instanceof Error ? error.message : String(error)
  }
  const durationMs = Date.now() - startedAt

  let mainProfileSummary = null
  let rendererProfileSummary = null
  if (captureProfile) {
    const [mainProf, rendProf] = await Promise.all([
      app.mainClient.stopCpuProfile().catch(() => null),
      app.rendererClient.stopCpuProfile().catch(() => null)
    ])
    if (mainProf) {
      writeCpuProfile(path.join(outDir, 'profiles', `${name}-main.cpuprofile`), mainProf)
      mainProfileSummary = summarizeCpuProfile(mainProf, { topN: 15 })
    }
    if (rendProf) {
      writeCpuProfile(path.join(outDir, 'profiles', `${name}-renderer.cpuprofile`), rendProf)
      rendererProfileSummary = summarizeCpuProfile(rendProf, { topN: 15 })
    }
  }

  const [mainMetrics, rendererMetrics] = await Promise.all([
    app.mainClient.evalJson('globalThis.__largeProfileMainProbe.snapshot()'),
    rendererProbe.snapshot()
  ])
  const diskAfter = measureProfileDiskBytes(userDataDir)
  const memAfter = sampleProcessTreeMemoryMb(app.rootPid)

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
  for (const s of report.scenarios) {
    if (s.profiles?.main?.topSelf?.length) {
      lines.push(
        `### ${s.name} — Main (active ${s.profiles.main.activeMs}ms, GC ${s.profiles.main.gcMs}ms)`
      )
      lines.push('```text')
      for (const f of s.profiles.main.topSelf.slice(0, 8)) {
        lines.push(
          `  self ${String(f.ms).padStart(7)}ms (${String(f.pctActive).padStart(5)}%)  ${f.fn}`
        )
      }
      lines.push('```')
    }
    if (s.profiles?.renderer?.topSelf?.length) {
      lines.push(
        `### ${s.name} — Renderer (active ${s.profiles.renderer.activeMs}ms, GC ${s.profiles.renderer.gcMs}ms)`
      )
      lines.push('```text')
      for (const f of s.profiles.renderer.topSelf.slice(0, 8)) {
        lines.push(
          `  self ${String(f.ms).padStart(7)}ms (${String(f.pctActive).padStart(5)}%)  ${f.fn}`
        )
      }
      lines.push('```')
    }
  }
  return `${lines.join('\n')}\n`
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const hardTimeout = setTimeout(() => {
    console.error(`[rig] Hard overall timeout (${opts.timeoutSec}s) exceeded`)
    process.exit(124)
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
      {
        label: 'profile-copy'
      }
    )
    fs.rmSync(runCopyDir, { recursive: true, force: true })
  }
  console.log(`[rig] Cloning seed profile to ${runCopyDir}...`)
  copyProfile(opts.seed, runCopyDir)

  const diskBeforeBoot = measureProfileDiskBytes(runCopyDir)
  let app = null
  const results = []

  try {
    console.log(
      '[rig] Launching hidden test copy (ORCA_LAYOUT_OWNER=main, ORCA_BACKGROUND_LAUNCH=1)...'
    )
    app = await launchHiddenOrca({
      userDataDir: runCopyDir,
      sandboxHome,
      pidLog,
      label: 'rig-run',
      bootTimeoutMs: 120_000
    })
    console.log(
      `[rig] Boot ready: targetsReady=${app.targetsReadyMs}ms, sessionReady=${app.sessionReadyMs}ms`
    )

    await installMainTelemetryProbe(app.mainClient)
    const rendererProbe = await installRendererTelemetryProbe(app.rendererClient)

    const coldStartMain = await app.mainClient.evalJson(
      'globalThis.__largeProfileMainProbe.snapshot()'
    )
    const coldStartRend = await rendererProbe.snapshot()
    const coldStartDisk = diffDiskBytes(diskBeforeBoot, measureProfileDiskBytes(runCopyDir))
    const coldStartMem = sampleProcessTreeMemoryMb(app.rootPid)

    if (opts.scenarios.includes('cold-start')) {
      results.push({
        name: 'cold-start',
        durationMs: app.sessionReadyMs,
        actionResult: {
          targetsReadyMs: app.targetsReadyMs,
          sessionReadyMs: app.sessionReadyMs
        },
        actionError: null,
        main: coldStartMain,
        renderer: coldStartRend,
        treeMemory: { before: null, after: coldStartMem },
        disk: coldStartDisk,
        profiles: { main: null, renderer: null }
      })
    }

    await sleep(3_000)

    const scenarioRunners = {
      'idle-minute': async () => {
        await sleep(opts.idleSec * 1000)
        return { idleSec: opts.idleSec }
      },
      'workspace-switch': () => runScenarioWorkspaceSwitch(app),
      'tab-lifecycle': () => runScenarioTabLifecycle(app),
      'sidebar-interact': () => runScenarioSidebarInteract(app),
      'worktree-refresh': () => runScenarioWorktreeRefresh(app),
      'pane-sleep-wake': () => runScenarioPaneSleepWake(app),
      'popout-roundtrip': () => runScenarioPopoutRoundtrip(app),
      'remote-reconnect': () => runScenarioRemoteReconnect(app)
    }

    for (const name of opts.scenarios) {
      if (name === 'cold-start') {
        continue
      }
      const runner = scenarioRunners[name]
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
      console.log(
        `[rig]   ${name}: wall=${res.durationMs}ms mainCpu=${res.main.mainCpuMs}ms(${res.main.mainCpuPct}%) stalls100=${res.main.stalls100} maxGap=${res.main.maxGapMs}ms rendBusy=${res.renderer.taskDurationMs}ms(${res.renderer.rendererBusyPct}%) longTasks=${res.renderer.longTasks} fallbacks=${res.main.layoutFallbackTotal ?? 0}/${res.renderer.layoutFallbackTotal ?? 0} disk+=${res.disk.totalGrowthKb}KB`
      )
      await sleep(1_000)
    }
  } finally {
    if (app) {
      await app.close({ graceful: true }).catch(() => {})
    }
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
    seedDir: opts.seed,
    seedReceipt,
    coldStart: app
      ? { targetsReadyMs: app.targetsReadyMs, sessionReadyMs: app.sessionReadyMs }
      : null,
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
