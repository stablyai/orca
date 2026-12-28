#!/usr/bin/env node
// Fleet-scale perf gate: OLD vs NEW on a ~1,900-workspace synthetic profile. Usage: docs/readme/fleet-perf-gate.md.
import { _electron as electron } from '@stablyai/playwright-test'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { buildCounterbalancedSchedule } from '../measurement/counterbalanced-benchmark-schedule.mjs'
import { CACHE_ROOT, ensureBuild, git, pruneCache, resolveCommit } from './fleet-gate-builds.mjs'
import { lockCacheEntryAsync, releaseHeldLocks } from './fleet-gate-cache-lock.mjs'
import { copyProfile, stopCopyDaemons } from './fleet-gate-copies.mjs'
import {
  createRunDir,
  daemonsGone,
  killLiveNow,
  reapStaleRunDirs,
  hasRecords,
  recordCopyLaunch,
  recordHelperLaunch,
  removeRunDir
} from './fleet-gate-run-dirs.mjs'
import { startVirtualDisplay } from './fleet-gate-display.mjs'
import { waitForAppWindow } from './fleet-gate-app-ready.mjs'
import { NEW_ONLY_SCENARIOS, parseArgs } from './fleet-gate-args.mjs'
import { hotPathChanges, isHotPath } from './fleet-gate-hot-paths.mjs'
import { installMainProbeIn, resetMainProbe, snapshotMainProbe } from './fleet-gate-main-probe.mjs'
import { installRendererProbe } from './fleet-gate-renderer-probe.mjs'
import {
  buildGateReport,
  burstRows,
  compareRuns,
  compareRunsPairs,
  deriveFloors,
  loadFloorsFile
} from './fleet-gate-report.mjs'
import { startMachineWatcher } from './fleet-gate-orca-process-census.mjs'
import { appMemorySoakIfAsked, appMemorySoakRows } from './fleet-gate-app-memory-soak.mjs'
import { chatMemoryOnce, chatMemoryRows } from './fleet-gate-chat-memory.mjs'
import { burstOnce, writeClaudeStub } from './fleet-gate-launch-burst.mjs'
import {
  closeStartupDialogs,
  measureScenarioWindow,
  pinClassicWorktreeCards,
  SCENARIOS,
  seedAgentStatuses
} from './fleet-gate-scenarios.mjs'
import {
  buildSyntheticFleetSeed,
  ensureFleetCorpus,
  readFleetCensus,
  readSeedReceipt,
  SEED_SHAPE
} from './fleet-gate-synthetic-seed.mjs'

const KEEP_SEEDS = 2
// Idle agents spread over this many workspaces; the #42104 report had ~500 keyed statuses on ~1,900 workspaces.
const AGENT_PANES = 200
// Copies and helpers to stop if the gate itself is stopped (a release bot's timeout, Ctrl-C).
const liveCleanups = new Set()
let launchesInFlight = 0
let stopping = false
// One close can take 30 s for the app plus a few seconds per daemon; a stop waits that long, then exits anyway.
const STOP_BUDGET_MS = 60_000

// Hidden windows never paint, so clicks and screenshots stall; on Linux the copy gets its own Xvfb, never a real desktop.
let virtualDisplay = null
// This gate's folder under the cache: every copy, temp file and helper record lives here (see fleet-gate-run-dirs.mjs).
let gateRunDir = null

function launchArgs(buildDir) {
  const keychain = ['--password-store=basic', '--use-mock-keychain']
  if (process.platform !== 'linux') {
    return [...keychain, buildDir]
  }
  // Pin X11 on Xvfb: Electron otherwise follows the session's Wayland hints and fails without a compositor.
  const display = virtualDisplay ? ['--ozone-platform=x11'] : ['--ozone-platform=headless']
  return [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-gpu-compositing',
    '--disable-gpu-sandbox',
    '--disable-dev-shm-usage',
    '--in-process-gpu',
    ...display,
    ...keychain,
    buildDir
  ]
}

function isolatedEnv(runDir, userDataDir) {
  const home = path.join(runDir, 'home')
  // Temp files stay in the gate's folder, which the gate (or the next gate's reap) deletes.
  const tmp = path.join(gateRunDir, 'tmp')
  for (const dir of [
    '',
    '.config',
    '.cache',
    '.local/share',
    '.local/state',
    '.claude',
    '.codex'
  ]) {
    fs.mkdirSync(path.join(home, dir), { recursive: true })
  }
  // Drop the launching Orca's own values so the copy never attaches to it.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith('ORCA_') &&
        ![
          'ELECTRON_RUN_AS_NODE',
          'NODE_OPTIONS',
          'WAYLAND_DISPLAY',
          'DISPLAY',
          'XDG_SESSION_TYPE',
          'ELECTRON_OZONE_PLATFORM_HINT',
          // Shells would still read the user's own rc files through these, whatever HOME says.
          'ZDOTDIR',
          'BASH_ENV',
          'ENV'
        ].includes(key)
    )
  )
  return {
    ...env,
    ...(virtualDisplay
      ? { DISPLAY: virtualDisplay.display, ORCA_E2E_HEADFUL: '1' }
      : { ORCA_E2E_HEADLESS: '1' }),
    NODE_ENV: 'development',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_E2E_USER_DATA_DIR: userDataDir,
    ORCA_E2E_HOME_DIR: home,
    ORCA_DISABLE_MACOS_LOGIN_SHELL: '1',
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CODEX_HOME: path.join(home, '.codex')
  }
}

/** Stops a copy's daemons and proves them gone; a failed ps never counts, so the copy's record stays. */
async function daemonsStopped(userDataDir) {
  try {
    await stopCopyDaemons(userDataDir)
    return await daemonsGone(userDataDir)
  } catch {
    return false
  }
}

/** Launches one hidden copy on userDataDir; close() quits it (gracefully first) and is safe to call twice. */
async function launchCopy({ buildDir, runDir, userDataDir, label, outDir, extraEnv = {} }) {
  if (stopping) {
    throw new Error('gate is stopping')
  }
  const executablePath = createRequire(path.join(buildDir, 'package.json'))('electron')
  // Counted until its close is registered, so a stop signal waits for a copy that is still starting.
  launchesInFlight += 1
  const launchRecord = recordCopyLaunch(runDir, userDataDir)
  let app
  try {
    app = await electron.launch({
      executablePath,
      args: [launchRecord.arg, ...launchArgs(buildDir)],
      env: { ...isolatedEnv(runDir, userDataDir), ...extraEnv },
      timeout: 180_000
    })
  } catch (error) {
    // Still in flight until its daemons are stopped and its record dropped, so a stop signal waits for it.
    // A failed daemon stop keeps the pending record, so the next gate's reap retries it.
    if (await daemonsStopped(userDataDir)) {
      launchRecord.forget()
    }
    launchesInFlight -= 1
    throw error
  }
  // Captured now: app.process() throws once the app object is closed.
  const child = app.process()
  launchRecord.commit(child.pid)
  const stderrTail = []
  let ownershipText = ''
  child.stderr?.on('data', (chunk) => {
    const text = String(chunk)
    if (/provider process ownership/i.test(text)) {
      ownershipText += text
    }
    stderrTail.push(...text.split('\n').filter(Boolean))
    stderrTail.splice(0, Math.max(0, stderrTail.length - 40))
  })
  let closing = null
  // Every caller, including a stop signal arriving mid-close, waits for the same full close.
  const close = () => {
    closing ??= closeOnce()
    return closing
  }
  const closeOnce = async () => {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 30_000))
    ])
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
    // A failed daemon stop keeps the record, so the run folder (and the next gate's reap) still knows the daemon.
    if (await daemonsStopped(userDataDir)) {
      launchRecord.forget()
    }
    liveCleanups.delete(close)
  }
  liveCleanups.add(close)
  launchesInFlight -= 1
  try {
    const page = await waitForAppWindow(app, { label, userDataDir, outDir, stderrTail })
    return { app, page, close, ownershipText: () => ownershipText }
  } catch (error) {
    await close()
    throw error
  }
}

/** A seed made by the OLD build, so NEW only ever opens it forward, as an upgrade would. */
async function ensureSeed({ oldSha, oldBuild, outDir }) {
  const seedsDir = path.join(CACHE_ROOT, 'seeds')
  const seedDir = path.join(seedsDir, oldSha)
  fs.mkdirSync(seedsDir, { recursive: true })
  const unlock = await lockCacheEntryAsync(seedDir)
  try {
    return await seedUnderLock({ seedsDir, seedDir, oldSha, oldBuild, outDir })
  } finally {
    unlock()
  }
}

async function seedUnderLock({ seedsDir, seedDir, oldSha, oldBuild, outDir }) {
  const existing = readSeedReceipt(seedDir)
  if (existing) {
    fs.utimesSync(path.join(seedDir, '.fleet-seed.json'), new Date(), new Date())
    return { seedDir, receipt: existing }
  }
  console.log(`[fleet-gate] seeding a synthetic fleet with ${oldSha.slice(0, 12)}`)
  const runDir = path.join(gateRunDir, 'seed')
  try {
    const receipt = await buildSyntheticFleetSeed({
      seedDir,
      workDir: path.join(runDir, 'user-data'),
      corpusDir: path.join(CACHE_ROOT, 'corpus'),
      builtBy: oldSha,
      launch: (userDataDir) =>
        launchCopy({ buildDir: oldBuild, runDir, userDataDir, label: 'seed', outDir })
    })
    console.log(`[fleet-gate] seed ${JSON.stringify(receipt)}`)
    pruneCache(seedsDir, '.fleet-seed.json', KEEP_SEEDS, new Set([seedDir]))
    return { seedDir, receipt }
  } finally {
    removeRunDir(runDir)
  }
}

async function readProvenMode(page) {
  return page.evaluate(async () => {
    const status = await window.api?.app?.desktopCoreOwner?.getStatus?.()
    return typeof status?.appliedOwner === 'string' ? status.appliedOwner : null
  })
}

async function measureOnce({
  arm,
  pairIndex,
  mode = null,
  backendRuntime = null,
  sha,
  buildDir,
  seedDir,
  options,
  runDir,
  outDir,
  repoRoot
}) {
  const userDataDir = path.join(runDir, 'user-data')
  copyProfile(seedDir, userDataDir)
  const stub = options.scenarios.includes('combined-load')
    ? writeClaudeStub(path.join(runDir, 'stub'), repoRoot)
    : null
  const extraEnv = {
    ...(stub
      ? { PATH: [path.dirname(stub.command), process.env.PATH ?? ''].join(path.delimiter) }
      : {}),
    ...(mode ? { ORCA_DESKTOP_CORE_OWNER: mode } : {}),
    ...(mode === 'backend' && backendRuntime
      ? { ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME: backendRuntime }
      : {})
  }
  const result = {
    arm,
    pair: pairIndex,
    sha,
    mode: null,
    windows: {},
    census: null,
    machine: null,
    notes: [],
    incomplete: []
  }
  const label = mode ? `${arm}-${mode}-${sha.slice(0, 11)}` : `${arm}-${sha.slice(0, 11)}`
  const stopMachine = startMachineWatcher(path.join(runDir, 'home'), os)
  const { app, page, close } = await launchCopy({
    buildDir,
    runDir,
    userDataDir,
    label,
    outDir,
    extraEnv
  })
  try {
    if (mode) {
      const appliedOwner = await readProvenMode(page)
      result.mode = appliedOwner
      if (appliedOwner !== mode) {
        throw new Error(
          `${label}: expected desktopCoreOwner ${mode}, got ${String(appliedOwner ?? 'unavailable')}`
        )
      }
    }
    const probeState = await installMainProbeIn(app)
    if (probeState === 'installed-without-invoke') {
      result.incomplete.push('main probe could not count invoke(): R→M would miss requests')
    }
    const renderer = await installRendererProbe(page)
    result.storeBreakpoints = renderer.breakpoints
    result.storeMeasured = renderer.storeMeasured
    if (!result.storeMeasured) {
      result.notes.push(`${arm} store pubs/wakeups: not measured (probe could not attach)`)
    }
    const storeStatus = result.storeMeasured
      ? `${renderer.breakpoints} store breakpoint(s)`
      : 'store probe unavailable'
    const modeTag = result.mode ? ` mode=${result.mode};` : ''
    console.log(
      `[fleet-gate] ${label} up;${modeTag} ${storeStatus}; settling ${options.settleMs / 1000}s`
    )
    // Pinned twice: UI state may still be loading the first time, so only the post-settle result counts.
    await pinClassicWorktreeCards(page)
    const agents = await seedAgentStatuses({ page, userDataDir, count: AGENT_PANES })
    if (agents.panes === 0) {
      result.incomplete.push(`no idle agent statuses: ${JSON.stringify(agents)}`)
    } else if (agents.failed > 0) {
      result.notes.push(`agent statuses: ${JSON.stringify(agents)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, options.settleMs))
    await closeStartupDialogs(page, result.incomplete)
    const cards = await pinClassicWorktreeCards(page)
    if (cards !== 'classic') {
      result.incomplete.push(
        `worktree cards not pinned to classic (${cards}): OLD and NEW would differ`
      )
    }
    result.census = { ...(await readFleetCensus(page)), agentPanes: agents.panes }
    for (const [field, expected] of Object.entries(options.fullFleet ?? {})) {
      if (!(result.census[field] >= expected)) {
        result.incomplete.push(
          `fleet loaded ${String(result.census[field])} of ${String(expected)} ${field}`
        )
      }
    }
    await page.screenshot({ path: path.join(outDir, `${label}-${Date.now()}.png`) }).catch(() => {})
    for (const name of options.scenarios) {
      const windowMs = name === 'idle' ? options.idleWindowMs : options.windowMs
      const record = await measureScenarioWindow({
        name,
        app,
        page,
        userDataDir,
        windowMs,
        runDir,
        stub,
        renderer,
        storeMeasured: result.storeMeasured,
        resetMainProbe,
        snapshotMainProbe
      })
      if (record.undriven) {
        result.incomplete.push(`${name}: ${record.undriven}`)
      }
      result.windows[name] = record
      console.log(
        `[fleet-gate] ${label} ${name}: ${JSON.stringify(record.metrics)} ${record.driven.note ?? ''} top M→R ${record.topOut.join('; ')}`
      )
    }
  } finally {
    result.machine = stopMachine()
    await close()
    removeRunDir(runDir)
  }
  return result
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const hasModes = options.oldMode !== null || options.newMode !== null
  if (options.backendRuntime && !fs.existsSync(options.backendRuntime)) {
    throw new Error(`--backend-runtime not found: ${options.backendRuntime}`)
  }
  const floorsFile = options.floors ? loadFloorsFile(options.floors) : null
  const repoRoot = git(process.cwd(), ['rev-parse', '--show-toplevel'])
  const newSha = resolveCommit(repoRoot, options.new)
  const oldSha = options.old
    ? resolveCommit(repoRoot, options.old)
    : hasModes
      ? newSha
      : git(repoRoot, ['merge-base', 'origin/main', newSha])
  // The two builds' trees, not merge-base semantics: release tags often sit on sibling branches.
  const hot = hotPathChanges(oldSha, newSha, repoRoot, isHotPath, true)
  if (hot.length === 0 && !options.force && !hasModes) {
    console.log('skipped: no hot-path changes')
    return
  }
  if (options.pathsOnly) {
    console.log(`hot-path changes (${hot.length}): ${hot.slice(0, 10).join(', ')}`)
    return
  }
  const outDir = options.out ?? path.join(CACHE_ROOT, 'reports')
  fs.mkdirSync(outDir, { recursive: true })
  const reaped = await reapStaleRunDirs()
  if (reaped > 0) {
    console.log(`[fleet-gate] reaped ${String(reaped)} run folder(s) a stopped gate left behind`)
  }
  gateRunDir = createRunDir('gate')
  // Synchronous cache work comes first, before stop handlers exist, so a stop signal still ends it at once.
  const oldBuild = ensureBuild(repoRoot, oldSha)
  const builds = {
    old: oldBuild,
    new: newSha === oldSha ? oldBuild : ensureBuild(repoRoot, newSha)
  }
  if (!options.seed) {
    ensureFleetCorpus(path.join(CACHE_ROOT, 'corpus'))
  }
  installStopHandlers()
  virtualDisplay = await startVirtualDisplay(recordHelperLaunch(gateRunDir))
  // Its bound is calibrated on Linux only; elsewhere ask for it with --scenarios and read the number.
  const chatMemoryDefault = process.platform === 'linux' ? ['chat-memory'] : []
  // Without a private display copies stay hidden and unpainted, so clicks and focus can't be driven.
  options.scenarios ??= hasModes
    ? virtualDisplay
      ? Object.keys(SCENARIOS)
      : ['idle', 'streaming']
    : virtualDisplay
      ? [...Object.keys(SCENARIOS), 'burst', ...chatMemoryDefault]
      : ['idle', 'streaming', 'burst', ...chatMemoryDefault]
  const seed = options.seed
    ? { seedDir: options.seed, receipt: null }
    : await ensureSeed({ oldSha, oldBuild: builds.old, outDir })
  const shas = { old: oldSha, new: newSha }
  const modes = { old: options.oldMode, new: options.newMode }
  const runs = []
  const schedule =
    options.runs === 1 ? [['old', 'new']] : buildCounterbalancedSchedule(options.runs, 'old', 'new')
  const runsRoot = gateRunDir
  const windowScenarios = options.scenarios.filter((name) => !NEW_ONLY_SCENARIOS.includes(name))
  const bursts = []
  // Each run removes its own copy; the gate's folder (runsRoot) goes when the gate exits.
  for (
    let pairIndex = 0;
    pairIndex < (windowScenarios.length > 0 ? schedule.length : 0);
    pairIndex += 1
  ) {
    for (const arm of schedule[pairIndex]) {
      runs.push(
        await measureOnce({
          arm,
          pairIndex,
          mode: modes[arm],
          backendRuntime: options.backendRuntime,
          sha: shas[arm],
          buildDir: builds[arm],
          seedDir: seed.seedDir,
          options: {
            ...options,
            scenarios: windowScenarios,
            fullFleet: seed.receipt
              ? {
                  workspaces: SEED_SHAPE.worktrees + SEED_SHAPE.folders,
                  chatTabs: SEED_SHAPE.chats,
                  terminalTabs: SEED_SHAPE.terminals
                }
              : null
          },
          outDir,
          repoRoot,
          runDir: path.join(runsRoot, `${arm}-${runs.length}`)
        })
      )
    }
  }
  // The burst judges NEW alone, so OLD never pays for a fleet launch under full CPU load.
  if (options.scenarios.includes('burst')) {
    bursts.push(
      await burstOnce({
        launchCopy,
        liveCleanups,
        recordHelper: () => recordHelperLaunch(gateRunDir),
        arm: 'new',
        sha: shas.new,
        buildDir: builds.new,
        seedDir: seed.seedDir,
        outDir,
        repoRoot,
        minWorkspaces: seed.receipt ? SEED_SHAPE.worktrees + SEED_SHAPE.folders : 0,
        runDir: path.join(runsRoot, 'burst-new')
      })
    )
  }
  // Absolute like the burst, so it runs on NEW only.
  const chatMemory = []
  if (options.scenarios.includes('chat-memory')) {
    // A failed step reports INCOMPLETE instead of losing the windows and burst measured before it.
    chatMemory.push(
      await chatMemoryOnce({
        launchCopy,
        arm: 'new',
        sha: shas.new,
        buildDir: builds.new,
        seedDir: seed.seedDir,
        outDir,
        repoRoot,
        options,
        runDir: path.join(runsRoot, 'chat-memory-new')
      }).catch((error) => ({
        arm: 'new',
        incomplete: [`chat-mem: ${String(error?.message ?? error)}`]
      }))
    )
  }
  const soak = await appMemorySoakIfAsked({
    launchCopy,
    shas,
    builds,
    seed,
    outDir,
    repoRoot,
    options,
    runsRoot
  })
  const derivedFloors =
    hasModes && options.oldMode === options.newMode
      ? deriveFloors(runs, windowScenarios, { platform: process.platform, hostname: os.hostname() })
      : null
  if (options.writeFloors && derivedFloors) {
    fs.mkdirSync(path.dirname(options.writeFloors), { recursive: true })
    fs.writeFileSync(options.writeFloors, `${JSON.stringify(derivedFloors, null, 2)}\n`)
  }
  const rows = [
    ...(hasModes
      ? compareRunsPairs(runs, windowScenarios, floorsFile)
      : compareRuns(runs, windowScenarios)),
    ...burstRows(bursts),
    ...chatMemoryRows(chatMemory),
    ...appMemorySoakRows(soak)
  ]
  const { census, incomplete, text, result, open } = buildGateReport({
    oldSha,
    newSha,
    modes,
    hasModes,
    backendRuntime: options.backendRuntime,
    options,
    windowScenarios,
    runs,
    bursts,
    chatMemory,
    soak,
    rows,
    derivedFloors,
    seed,
    hot,
    hostname: os.hostname(),
    platform: process.platform,
    virtualDisplay
  })
  const stem = path.join(
    outDir,
    `fleet-gate-${oldSha.slice(0, 11)}-${newSha.slice(0, 11)}-${Date.now()}`
  )
  fs.writeFileSync(
    `${stem}.json`,
    `${JSON.stringify({ oldSha, newSha, ...(hasModes ? { modes, floors: floorsFile, derivedFloors, open } : {}), result, hot, census, incomplete, runs, bursts, chatMemory, soak, rows }, null, 2)}\n`
  )
  fs.writeFileSync(`${stem}.txt`, `${text}\n`)
  console.log('=== FLEET GATE TABLE ===')
  console.log(text)
  console.log(`=== END FLEET GATE TABLE === (raw ${stem}.json)`)
  process.exitCode = { PASS: 0, FAIL: 1, INCOMPLETE: 2 }[result]
}

// Copies still mid-launch register only once up, so keep going until none are left or the budget runs out.
async function stopEverything() {
  const deadline = Date.now() + STOP_BUDGET_MS
  while ((liveCleanups.size > 0 || launchesInFlight > 0) && Date.now() < deadline) {
    await Promise.race([
      Promise.allSettled([...liveCleanups].map((cleanup) => cleanup())),
      new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now())))
    ])
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

/** A stopped gate still stops its copies, their daemons, the CPU load and Xvfb, and frees its cache locks. */
function installStopHandlers() {
  // SIGHUP: the terminal or remote session running the gate went away.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      stopping = true
      console.error(`[fleet-gate] ${signal}: stopping copies`)
      void stopEverything().finally(() => {
        virtualDisplay?.stop()
        releaseHeldLocks()
        process.exit(2)
      })
    })
  }
}

// Last resort for any exit path that skipped the graceful closes (a thrown error, a stop signal's process.exit).
process.on('exit', () => {
  killLiveNow()
  // A copy still launching isn't in the live list yet: keep its pending record for the next gate's reap.
  if (gateRunDir && launchesInFlight === 0 && !hasRecords(gateRunDir)) {
    fs.rmSync(gateRunDir, { recursive: true, force: true })
  }
})

// Exit explicitly: a launched copy's driver handles otherwise keep the process (and its qa-gate slot) alive.
main()
  .catch((error) => {
    console.error(`[fleet-gate] ${error.stack ?? error}`)
    process.exitCode = 2
  })
  .finally(() => {
    virtualDisplay?.stop()
    process.exit()
  })
