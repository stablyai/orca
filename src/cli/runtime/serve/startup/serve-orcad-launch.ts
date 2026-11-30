/** The app selects the local serve runtime; the CLI runs that selection. */
import type { ChildProcess } from 'node:child_process'
import { dirname, join } from 'node:path'
import { runProcess, spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import {
  ORCAD_LOCAL_SERVE_SELECTION_ENTRY,
  ORCAD_LOCAL_SERVE_SELECTION_FLAGS as FLAGS,
  SERVE_RUNTIME_ENV,
  parseServeRuntimeSelection,
  type ServeRuntimeSelection
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import { waitForRecipeJson } from './serve-recipe-json'
import {
  SERVE_CHILD_FORCE_KILL_GRACE_MS,
  superviseForegroundServe
} from '../updates/serve-update-supervisor'
import {
  isSupervisedSpawnHeld,
  trackServeChild,
  untrackServeChild
} from '../supervision/serve-supervised-stop'
import { redactingSpawn, shouldRedactSupervisedStdout } from './serve-pairing-redaction'
import {
  orcadServeArgs,
  type ServeOrcaAppArgs
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { ORCA_SERVE_APPIMAGE_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { SPEECH_RECOGNIZER_DIR_ENV } from '../../../../shared/speech/native-recognizer/speech-recognizer-package'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { parseServeSupervisorMessage } from '../../../../shared/remote-runtime/serve-supervisor/serve-update-handoff'
import { serveSignalExitError } from './serve-signal-exit-diagnostic'
import {
  resolveOrcadUpdateHealthTimeoutMs,
  type SupervisedOrcadTarballUpdate
} from '../updates/serve-orcad-tarball-update'

/** A first run may download and verify the pinned Node; bound it well past that. */
const SELECTION_TIMEOUT_MS = 10 * 60_000

export async function resolveLocalServeRuntime(
  options: {
    executable: string
    appRoot: string
    userDataPath: string
    usesMacUpdateHandoff: boolean
    env?: NodeJS.ProcessEnv
  },
  run: typeof runProcess = runProcess
): Promise<ServeRuntimeSelection> {
  // orcad has no updater; keep Electron for packaged macOS update handoffs unless orcad is asked for,
  // e.g. over SSH with no desktop login, where Electron cannot start.
  if (options.usesMacUpdateHandoff && (options.env ?? process.env)[SERVE_RUNTIME_ENV] !== 'orcad') {
    return {
      kind: 'electron',
      reason:
        'packaged macOS serve stays on Electron so paired clients can still update it (orcad has no app updater)'
    }
  }
  const entry = join(options.appRoot, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
  try {
    const result = await run({
      program: options.executable,
      args: [entry, FLAGS.userData, options.userDataPath, FLAGS.appRoot, options.appRoot],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      // Show pinned-Node download progress so first-run selection does not appear hung.
      stdio: ['ignore', 'pipe', 'inherit'],
      timeoutMs: SELECTION_TIMEOUT_MS
    })
    return (
      parseServeRuntimeSelection(result.stdout) ?? {
        kind: 'electron',
        reason: `the app did not answer which serve host to use (exit ${String(result.code)})`
      }
    )
  } catch (error) {
    return {
      kind: 'electron',
      reason: `the app could not check orcad: ${error instanceof Error ? error.message : String(error)}`
    }
  }
}

export type OrcadPendingUpdateHealthWatch = {
  targetVersion: string
  timeoutMs?: number
  onHealthFailure: (reason: string) => Promise<void> | void
}

/** Electron serve binds every interface (`exposeNetworkByDefault`); orcad does it on request. */
export async function serveWithOrcad(
  selection: Extract<ServeRuntimeSelection, { kind: 'orcad' }>,
  args: ServeOrcaAppArgs,
  userDataPath: string,
  /** The caller's environment without `ELECTRON_RUN_AS_NODE`. */
  baseEnv: NodeJS.ProcessEnv,
  /** The app's browser client; the slot does not carry one, so orcad serves it from here. */
  webClientRoot?: string,
  /** orcad’s slot has no speech recognizer; use the app’s copy. */
  speechRecognizerDir?: string,
  appImagePath?: string,
  tarballUpdate?: SupervisedOrcadTarballUpdate | null
): Promise<number> {
  const pendingState =
    args.supervise && args.recipeJson !== true && tarballUpdate
      ? await tarballUpdate.preparePendingHealthAttempt(() => isSupervisedSpawnHeld())
      : null
  if (tarballUpdate?.isCurrentSuperseded()) {
    return 0
  }
  const pendingUpdateHealth: OrcadPendingUpdateHealthWatch | null =
    pendingState && tarballUpdate
      ? {
          targetVersion: pendingState.targetVersion,
          onHealthFailure: (reason) =>
            tarballUpdate.rollbackAfterHealthFailure(pendingState, reason)
        }
      : null
  const usesHealthChannel = args.recipeJson !== true && Boolean(pendingUpdateHealth)
  const spec: ProcessSpec = {
    program: selection.runtime,
    args: [selection.entry, ...orcadServeArgs(args, webClientRoot)],
    detached: args.recipeJson === true,
    cwd: dirname(selection.entry),
    stdio:
      args.recipeJson === true
        ? ['ignore', 'pipe', 'inherit']
        : usesHealthChannel
          ? ['inherit', 'inherit', 'inherit', 'ipc']
          : 'inherit',
    env: {
      ...baseEnv,
      // The desktop's profile: its instance lock makes the two refuse each other.
      ORCA_USER_DATA: userDataPath,
      ORCA_VERSION: selection.version,
      // Always set: a value inherited from an Orca terminal would name another install's copy.
      [SPEECH_RECOGNIZER_DIR_ENV]: speechRecognizerDir ?? '',
      [ORCA_SERVE_APPIMAGE_ENV]: appImagePath ?? '',
      // A service manager restarts this server, so it must not run terminals that die with it.
      [ORCA_SERVE_SUPERVISED_ENV]: args.supervise === true ? '1' : ''
    }
  }
  const spawnChild = shouldRedactSupervisedStdout(args.supervise === true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  if (isSupervisedSpawnHeld()) {
    return 0
  }
  const child = spawnChild(spec)
  if (args.recipeJson) {
    return waitForRecipeJson(child)
  }
  if (pendingUpdateHealth) {
    return waitForOrcadChildWithHealthCheck(child, pendingUpdateHealth)
  }
  return superviseForegroundServe({
    spec,
    spawnChild,
    child,
    handoffPath: null,
    expectedHandoff: null
  })
}

export function waitForOrcadChildWithHealthCheck(
  child: ChildProcess,
  watch: OrcadPendingUpdateHealthWatch
): Promise<number> {
  return new Promise((resolveWait, rejectWait) => {
    const forwardsHangup = process.platform === 'linux'
    const forwardedSignals = new Set<NodeJS.Signals>()
    const timeoutMs = watch.timeoutMs ?? resolveOrcadUpdateHealthTimeoutMs()
    let healthy = false
    let failedReason: string | null = null
    let childSettled = false
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null
    let readyTimer: ReturnType<typeof setTimeout> | null = null

    const terminateChild = (): void => {
      if (childSettled) {
        return
      }
      child.kill('SIGTERM')
      forceKillTimer ??= setTimeout(() => child.kill('SIGKILL'), SERVE_CHILD_FORCE_KILL_GRACE_MS)
    }

    const forwardSignal = (signal: NodeJS.Signals): void => {
      if (process.platform !== 'win32') {
        forwardedSignals.add(signal)
        child.kill(signal)
      }
      forceKillTimer ??= setTimeout(() => child.kill('SIGKILL'), SERVE_CHILD_FORCE_KILL_GRACE_MS)
    }

    const tracked = { pid: child.pid ?? null, stop: () => forwardSignal('SIGTERM') }

    const handleMessage = (value: unknown): void => {
      const message = parseServeSupervisorMessage(value)
      if (!message || healthy || failedReason !== null) {
        return
      }
      if (readyTimer) {
        clearTimeout(readyTimer)
        readyTimer = null
      }
      if (message.version !== watch.targetVersion) {
        failedReason = `Replacement reported version ${message.version}; expected ${watch.targetVersion}.`
        terminateChild()
        return
      }
      healthy = true
    }

    const cleanup = (): void => {
      untrackServeChild(tracked)
      process.off('SIGINT', forwardSignal)
      process.off('SIGTERM', forwardSignal)
      if (forwardsHangup) {
        process.off('SIGHUP', forwardSignal)
      }
      if (typeof child.off === 'function') {
        child.off('message', handleMessage)
      }
      if (forceKillTimer) {
        clearTimeout(forceKillTimer)
      }
      if (readyTimer) {
        clearTimeout(readyTimer)
      }
    }

    process.on('SIGINT', forwardSignal)
    process.on('SIGTERM', forwardSignal)
    if (forwardsHangup) {
      process.on('SIGHUP', forwardSignal)
    }
    if (typeof child.on === 'function') {
      child.on('message', handleMessage)
    }
    trackServeChild(tracked)

    readyTimer = setTimeout(() => {
      if (!healthy && failedReason === null) {
        failedReason = `Updated server did not report healthy on version ${watch.targetVersion} within ${timeoutMs}ms.`
        terminateChild()
      }
    }, timeoutMs)

    const handleExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      childSettled = true
      cleanup()
      const signalWasForwarded = signal !== null && forwardedSignals.has(signal)
      const finish = (): void => {
        if (typeof code === 'number' || signalWasForwarded) {
          resolveWait(code ?? 0)
          return
        }
        if (!healthy) {
          resolveWait(1)
          return
        }
        rejectWait(serveSignalExitError(signal))
      }
      if (!healthy && !signalWasForwarded) {
        const reason =
          failedReason ??
          (signal
            ? `Updated server exited on signal ${signal} before completing its health check.`
            : `Updated server exited with code ${String(code ?? 1)} before completing its health check.`)
        void Promise.resolve(watch.onHealthFailure(reason))
          .catch((error: unknown) => {
            process.stderr.write(`[serve] could not roll back failed update: ${String(error)}\n`)
          })
          .finally(finish)
        return
      }
      finish()
    }

    child.once('error', (error) => {
      childSettled = true
      cleanup()
      child.off('exit', handleExit)
      void Promise.resolve(
        watch.onHealthFailure(`Could not start updated server: ${error.message}`)
      )
        .catch(() => undefined)
        .finally(() => rejectWait(error))
    })
    child.once('exit', handleExit)
  })
}
