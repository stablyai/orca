/** The app selects the local serve runtime; the CLI runs that selection. */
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
import { superviseForegroundServe } from '../updates/serve-update-supervisor'
import { isSupervisedSpawnHeld } from '../supervision/serve-supervised-stop'
import { redactingSpawn, shouldRedactSupervisedStdout } from './serve-pairing-redaction'
import {
  orcadServeArgs,
  type ServeOrcaAppArgs
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { ORCA_SERVE_APPIMAGE_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { SPEECH_RECOGNIZER_DIR_ENV } from '../../../../shared/speech/native-recognizer/speech-recognizer-package'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import type { SupervisedOrcadTarballUpdate } from '../updates/serve-orcad-tarball-update'
import {
  waitForOrcadChildWithHealthCheck,
  type OrcadPendingUpdateHealthWatch
} from '../updates/serve-orcad-health-watch'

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

/** Select and run orcad when available, or roll back a broken supervised tarball update; null falls through to Electron. */
export async function tryServeWithOrcad(options: {
  executable: string
  appRoot: string
  args: ServeOrcaAppArgs
  userDataPath: string
  usesMacUpdateHandoff: boolean
  baseEnv: NodeJS.ProcessEnv
  webClientRoot?: string
  speechRecognizerDir?: string
  appImagePath?: string
  tarballUpdate?: SupervisedOrcadTarballUpdate | null
  refuseIfProfileServed: (
    args: ServeOrcaAppArgs,
    userDataPath: string
  ) => Promise<number | null> | null
}): Promise<number | null> {
  const selection = await resolveLocalServeRuntime({
    executable: options.executable,
    appRoot: options.appRoot,
    userDataPath: options.userDataPath,
    usesMacUpdateHandoff: options.usesMacUpdateHandoff
  })
  if (selection.kind === 'orcad') {
    const refusal = options.args.supervise
      ? await options.refuseIfProfileServed(options.args, options.userDataPath)
      : null
    if (refusal !== null) {
      return refusal
    }
    process.stderr.write(`[serve] running on orcad ${selection.version}\n`)
    return serveWithOrcad(
      selection,
      options.args,
      options.userDataPath,
      options.baseEnv,
      options.webClientRoot,
      options.speechRecognizerDir,
      options.appImagePath,
      options.tarballUpdate
    )
  }
  if (options.args.supervise && options.tarballUpdate) {
    await options.tarballUpdate.rollbackPendingHealthIfActive(
      selection.reason ?? 'Could not select the updated orcad runtime.'
    )
    return 1
  }
  if (selection.reason) {
    process.stderr.write(`[serve] using Electron serve: ${selection.reason}\n`)
  }
  return null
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
  if (await tarballUpdate?.isCurrentSuperseded()) {
    if (pendingState && tarballUpdate) {
      await tarballUpdate.releasePendingHealthAttempt(pendingState)
    }
    return 0
  }
  const pendingUpdateHealth: OrcadPendingUpdateHealthWatch | null =
    pendingState && tarballUpdate
      ? {
          targetVersion: pendingState.targetVersion,
          onHealthFailure: (reason) =>
            tarballUpdate.rollbackAfterHealthFailure(pendingState, reason),
          onInterrupted: () => tarballUpdate.releasePendingHealthAttempt(pendingState)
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
    if (pendingState && tarballUpdate) {
      await tarballUpdate.releasePendingHealthAttempt(pendingState)
    }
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
