#!/usr/bin/env node

import { _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { collectRendererDiagnostics } from './linux-wayland-renderer-diagnostics.mjs'
import { detachedDesktopSession } from '../../test-runtime/environment/detached-desktop-session.mjs'
import {
  assertKeyboardInputWorks,
  assertScrollbackBufferWorks,
  setupTerminal
} from './linux-wayland-terminal-exercise.mjs'
import {
  createPhaseLogger,
  runWithTimeout,
  startValidationWatchdog
} from './linux-wayland-validation-watchdog.mjs'

const rootDir = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)))
const outMain = path.join(rootDir, 'out', 'main', 'index.js')
const timeoutMs = 45_000
const rendererSetupTimeoutMs = 30_000
const appCloseTimeoutMs = 5_000
const validationWatchdogMs = 7 * 60_000
const gpuCrashPattern =
  /GPU process (?:exited unexpectedly|isn't usable)|gpu_data_manager|exit[_ -]?code=8704/i

function parseArgs() {
  const modeArg = process.argv.find((arg) => arg.startsWith('--mode='))
  const mode = modeArg?.slice('--mode='.length) ?? 'verify-fix'
  if (mode !== 'verify-fix' && mode !== 'baseline' && mode !== 'verify-workaround') {
    throw new Error(`Unsupported --mode=${mode}`)
  }
  return { mode }
}

function run(command, args, options = {}) {
  execFileSync(command, args, {
    cwd: rootDir,
    env: process.env,
    stdio: 'inherit',
    ...options
  })
}

function assertWaylandHost() {
  if (process.platform !== 'linux') {
    throw new Error('Wayland GPU sandbox validation must run on Linux.')
  }
  if (
    !process.env.WAYLAND_DISPLAY &&
    process.env.XDG_SESSION_TYPE !== 'wayland' &&
    process.env.ELECTRON_OZONE_PLATFORM_HINT !== 'wayland'
  ) {
    throw new Error('Wayland GPU sandbox validation requires a Wayland session.')
  }
}

function ensureElectronRuntime() {
  run(process.execPath, [
    'config/scripts/native-build/node-addons/ensure-native-runtime.mjs',
    '--runtime=electron'
  ])
}

function buildAppIfNeeded() {
  if (process.env.SKIP_BUILD === '1' && existsSync(outMain)) {
    console.log('[wayland-gpu] SKIP_BUILD=1 and out/main/index.js exists; skipping build.')
    return
  }
  run('npx', ['electron-vite', 'build', '--mode', 'e2e'])
}

function createGitRepo() {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'orca-wayland-gpu-repo-'))
  run('git', ['init'], { cwd: repoDir, stdio: 'pipe' })
  run('git', ['config', 'user.email', 'wayland-gpu@test.local'], { cwd: repoDir, stdio: 'pipe' })
  run('git', ['config', 'user.name', 'Wayland GPU Test'], { cwd: repoDir, stdio: 'pipe' })
  writeFileSync(path.join(repoDir, 'README.md'), '# Wayland GPU sandbox validation\n')
  writeFileSync(path.join(repoDir, 'package.json'), '{"private":true,"type":"module"}\n')
  run('git', ['add', '-A'], { cwd: repoDir, stdio: 'pipe' })
  run('git', ['commit', '-m', 'Initial validation fixture'], { cwd: repoDir, stdio: 'pipe' })
  return repoDir
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function closeElectronApp(app) {
  if (!app) {
    return
  }

  const electronProcess = app.process()
  let closeError
  const didClose = await Promise.race([
    app.close().then(
      () => true,
      (error) => {
        closeError = error
        return false
      }
    ),
    delay(appCloseTimeoutMs).then(() => false)
  ])

  if (didClose) {
    return
  }

  if (closeError) {
    console.warn(
      `[wayland-gpu] Electron close failed: ${closeError instanceof Error ? closeError.message : closeError}`
    )
  }
  // Bound teardown because reproduced GPU stall can wedge Chromium after evidence collection.
  if (electronProcess && electronProcess.exitCode === null && electronProcess.signalCode === null) {
    console.warn('[wayland-gpu] Electron did not close cleanly; killing the app process.')
    electronProcess.kill('SIGKILL')
    await Promise.race([
      new Promise((resolve) => electronProcess.once('exit', resolve)),
      delay(appCloseTimeoutMs)
    ])
  }
}

async function assertGpuCompositing(app) {
  const compositing = await runWithTimeout(
    'GPU feature status',
    () => app.evaluate(({ app: electronApp }) => electronApp.getGPUFeatureStatus().gpu_compositing),
    rendererSetupTimeoutMs
  )
  if (compositing !== 'enabled') {
    throw new Error(
      `GPU compositing is ${String(compositing)}. Use a GL-capable Wayland compositor for this check.`
    )
  }
}

async function runValidation(mode) {
  assertWaylandHost()
  ensureElectronRuntime()
  buildAppIfNeeded()

  const repoPath = createGitRepo()
  const userDataPath = mkdtempSync(path.join(tmpdir(), 'orca-wayland-gpu-userdata-'))
  // E2E flag disables Linux GPU and invalidates repro; explicitly confine Codex/Node homes to disposable profile instead.
  const isolatedHome = path.join(userDataPath, 'home')
  mkdirSync(isolatedHome, { recursive: true })
  const runId = `${Date.now()}`
  let app
  let page
  const baseline = mode === 'baseline'
  const expectBypass = baseline || mode === 'verify-workaround'
  let commandLineSwitches = null
  const stderrLines = []
  const validationState = {
    startedAt: Date.now(),
    phase: 'initial'
  }
  const logPhase = createPhaseLogger({
    startedAt: validationState.startedAt,
    onPhase: (phase) => {
      validationState.phase = phase
    }
  })
  const stopWatchdog = startValidationWatchdog({
    timeoutMs: validationWatchdogMs,
    onTimeout: async () => {
      const gpuCrashLines = stderrLines.filter((line) => gpuCrashPattern.test(line))
      const rendererDiagnostics = await collectRendererDiagnostics(page)
      const payload = {
        mode,
        watchdogTimedOut: true,
        phase: validationState.phase,
        elapsedMs: Date.now() - validationState.startedAt,
        switches: commandLineSwitches,
        rendererDiagnostics,
        gpuCrashLines
      }
      console.error(JSON.stringify(payload, null, 2))
      return 1
    }
  })

  try {
    const {
      ELECTRON_RUN_AS_NODE: _unused,
      DISPLAY: _display,
      CODEX_HOME: _codexHome,
      ORCA_CODEX_HOME: _orcaCodexHome,
      ...env
    } = process.env
    void _unused
    void _display
    void _codexHome
    void _orcaCodexHome
    logPhase('launch.start')
    app = await runWithTimeout(
      'Electron launch',
      () =>
        electron.launch({
          // Playwright otherwise injects --no-sandbox and bypasses the GPU zygote.
          chromiumSandbox: true,
          args: [
            '--ozone-platform=wayland',
            ...(baseline ? ['--disable-gpu-sandbox'] : []),
            outMain
          ],
          env: {
            ...env,
            ...detachedDesktopSession(env, userDataPath),
            NODE_ENV: 'development',
            ORCA_BACKGROUND_LAUNCH: '1',
            ORCA_DEV_USER_DATA_PATH: userDataPath,
            HOME: isolatedHome,
            USERPROFILE: isolatedHome,
            ELECTRON_ENABLE_LOGGING: '1',
            ELECTRON_ENABLE_STACK_DUMPING: '1',
            ELECTRON_OZONE_PLATFORM_HINT: 'wayland',
            XDG_SESSION_TYPE: 'wayland'
          }
        }),
      timeoutMs
    )
    logPhase('launch.done')
    app.process().stderr?.on('data', (chunk) => {
      const text = chunk.toString()
      stderrLines.push(...text.split(/\r?\n/).filter(Boolean))
      if (process.env.ORCA_WAYLAND_GPU_VERBOSE === '1') {
        process.stderr.write(text)
      }
    })

    logPhase('app.when-ready')
    await runWithTimeout(
      'Electron app readiness',
      () =>
        app.evaluate(async ({ app: electronApp }) => {
          await electronApp.whenReady()
        }),
      rendererSetupTimeoutMs
    )
    commandLineSwitches = await runWithTimeout(
      'Electron command-line switches',
      () =>
        app.evaluate(({ app: electronApp }) => ({
          noSandbox: electronApp.commandLine.hasSwitch('no-sandbox'),
          disableGpuSandbox: electronApp.commandLine.hasSwitch('disable-gpu-sandbox'),
          disableGpu: electronApp.commandLine.hasSwitch('disable-gpu'),
          ozonePlatform: electronApp.commandLine.getSwitchValue('ozone-platform'),
          enableFeatures: electronApp.commandLine.getSwitchValue('enable-features')
        })),
      rendererSetupTimeoutMs
    )
    logPhase(
      'app.switches',
      `disableGpuSandbox=${commandLineSwitches.disableGpuSandbox} disableGpu=${commandLineSwitches.disableGpu}`
    )

    if (commandLineSwitches.noSandbox || commandLineSwitches.disableGpuSandbox !== expectBypass) {
      throw new Error(`Unexpected sandbox switches for ${mode}.`)
    }
    if (commandLineSwitches.disableGpu) {
      throw new Error('Wayland validation requires hardware acceleration.')
    }
    if (
      /\b(EarlyEstablishGpuChannel|EstablishGpuChannelAsync)\b/.test(
        commandLineSwitches.enableFeatures
      )
    ) {
      throw new Error('Expected lazy GPU channel startup on Linux Wayland.')
    }

    logPhase('window.first')
    page = await runWithTimeout('first renderer window', () => app.firstWindow(), timeoutMs)
    logPhase('window.load')
    await runWithTimeout(
      'renderer domcontentloaded',
      () => page.waitForLoadState('domcontentloaded'),
      rendererSetupTimeoutMs
    )
    logPhase('window.loaded')
    await assertGpuCompositing(app)
    const ptyId = await setupTerminal(page, repoPath, logPhase)
    logPhase('exercise.start')
    const scroll = await assertScrollbackBufferWorks(page, ptyId, runId, logPhase)
    const typedMarkers = await assertKeyboardInputWorks(page, ptyId, repoPath, runId, logPhase)
    const glRenderer = await runWithTimeout(
      'GL renderer',
      () =>
        page.evaluate(() => {
          const gl = document.createElement('canvas').getContext('webgl2')
          const info = gl?.getExtension('WEBGL_debug_renderer_info')
          return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null
        }),
      rendererSetupTimeoutMs
    )
    await assertGpuCompositing(app)
    const gpuCrashLines = stderrLines.filter((line) => gpuCrashPattern.test(line))

    if (gpuCrashLines.length > 0) {
      throw new Error(`GPU crash evidence appeared in stderr:\n${gpuCrashLines.join('\n')}`)
    }

    console.log(
      JSON.stringify(
        {
          mode,
          phase: validationState.phase,
          waylandDisplay: process.env.WAYLAND_DISPLAY ?? null,
          xdgSessionType: process.env.XDG_SESSION_TYPE ?? null,
          switches: commandLineSwitches,
          glRenderer,
          scroll,
          typedMarkers,
          gpuCrashLines
        },
        null,
        2
      )
    )
  } catch (error) {
    const gpuCrashLines = stderrLines.filter((line) => gpuCrashPattern.test(line))
    const rendererDiagnostics = await collectRendererDiagnostics(page)
    console.error(
      JSON.stringify(
        {
          mode,
          reason: error instanceof Error ? error.message : String(error),
          phase: validationState.phase,
          switches: commandLineSwitches,
          rendererDiagnostics,
          gpuCrashLines
        },
        null,
        2
      )
    )
    throw error
  } finally {
    stopWatchdog()
    await closeElectronApp(app)
    rmSync(repoPath, { recursive: true, force: true })
    rmSync(userDataPath, { recursive: true, force: true })
  }
}

const { mode } = parseArgs()
runValidation(mode).then(
  () => {
    // Finish after verdict even if stalled renderer leaves Playwright/Electron handles alive.
    process.exit(0)
  },
  (error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  }
)
