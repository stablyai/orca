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
import { superviseForegroundServe } from '../updates/serve-update-supervisor'
import { serveSignalExitError } from './serve-signal-exit-diagnostic'
import { isSupervisedSpawnHeld } from '../supervision/serve-supervised-stop'
import { redactingSpawn, shouldRedactSupervisedStdout } from './serve-pairing-redaction'
import {
  orcadServeArgs,
  type ServeOrcaAppArgs
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import {
  ORCA_SERVE_APPIMAGE_ENV,
  ORCA_SERVE_DESKTOP_PROFILE_ENV
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { SPEECH_RECOGNIZER_DIR_ENV } from '../../../../shared/speech/native-recognizer/speech-recognizer-package'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { ORCAD_SUPERVISOR_READY_MESSAGE_TYPE } from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { SupervisedOrcadUpdate } from '../updates/serve-orcad-update-controller'

/** A first run may download and verify the pinned Node; bound it well past that. */
const SELECTION_TIMEOUT_MS = 10 * 60_000

export async function loadLinuxSupervisedOrcadUpdate(options: {
  appRoot: string
  userDataPath: string
  args: ServeOrcaAppArgs
}): Promise<SupervisedOrcadUpdate | null> {
  if (process.platform !== 'linux') {
    return null
  }
  const { createSupervisedOrcadUpdate } =
    await import('../updates/serve-orcad-update-controller.js')
  return createSupervisedOrcadUpdate(options)
}

export async function loadSupervisedOrcadServiceHooks(
  orcadUpdate: SupervisedOrcadUpdate | null | undefined,
  hooks: {
    isStopped: () => boolean
    sleep: (ms: number) => Promise<void>
    log: (line: string) => void
    random: () => number
    onActivated: () => void
  }
) {
  if (!orcadUpdate) {
    return null
  }
  const { createSupervisedOrcadServiceHooks } =
    await import('../updates/serve-orcad-update-controller.js')
  return createSupervisedOrcadServiceHooks(orcadUpdate, hooks)
}

export async function resolveLocalServeRuntime(
  options: {
    executable: string
    appRoot: string
    userDataPath: string
    usesMacUpdateHandoff: boolean
    supervise?: boolean
    env?: NodeJS.ProcessEnv
  },
  run: typeof runProcess = runProcess
): Promise<ServeRuntimeSelection> {
  if (process.platform === 'linux' && options.supervise === true) {
    const { resolveSupervisedOrcadRuntimeSelection } =
      await import('../updates/serve-orcad-slot-selection.js')
    const activeSlot = await resolveSupervisedOrcadRuntimeSelection(
      options.appRoot,
      options.userDataPath,
      true
    )
    if (activeSlot) {
      return activeSlot
    }
  }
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

/** Build the foreground orcad ProcessSpec shared by normal launch and supervised cutover. */
export function buildOrcadServeProcessSpec(
  selection: Extract<ServeRuntimeSelection, { kind: 'orcad' }>,
  args: ServeOrcaAppArgs,
  userDataPath: string,
  /** The caller's environment without `ELECTRON_RUN_AS_NODE`. */
  baseEnv: NodeJS.ProcessEnv,
  /** The app's browser client; the slot does not carry one, so orcad serves it from here. */
  webClientRoot?: string,
  /** orcad's slot has no speech recognizer; use the app's copy. */
  speechRecognizerDir?: string,
  appImagePath?: string
): ProcessSpec {
  return {
    program: selection.runtime,
    args: [selection.entry, ...orcadServeArgs(args, webClientRoot)],
    detached: args.recipeJson === true,
    cwd: dirname(selection.entry),
    stdio:
      args.recipeJson === true
        ? ['ignore', 'pipe', 'inherit']
        : args.supervise === true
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
      // Shares the desktop's profile, so it must ask like the desktop, never grant on its own.
      [ORCA_SERVE_DESKTOP_PROFILE_ENV]: '1',
      // A service manager restarts this server, so it must not run terminals that die with it.
      [ORCA_SERVE_SUPERVISED_ENV]: args.supervise === true ? '1' : ''
    }
  }
}

export function superviseRunningOrcadChild(
  spec: ProcessSpec,
  child: ChildProcess,
  spawnChild: (spec: ProcessSpec) => ChildProcess = spawnProcess
): Promise<number> {
  if (child.exitCode !== null) {
    return Promise.resolve(child.exitCode)
  }
  if (child.signalCode !== null) {
    return Promise.reject(serveSignalExitError(child.signalCode))
  }
  return superviseForegroundServe({
    spec,
    spawnChild,
    child,
    handoffPath: null,
    expectedHandoff: null
  })
}

/** Electron serve binds every interface (`exposeNetworkByDefault`); orcad does it on request. */
export function serveWithOrcad(
  selection: Extract<ServeRuntimeSelection, { kind: 'orcad' }>,
  args: ServeOrcaAppArgs,
  userDataPath: string,
  /** The caller's environment without `ELECTRON_RUN_AS_NODE`. */
  baseEnv: NodeJS.ProcessEnv,
  /** The app's browser client; the slot does not carry one, so orcad serves it from here. */
  webClientRoot?: string,
  /** orcad's slot has no speech recognizer; use the app's copy. */
  speechRecognizerDir?: string,
  appImagePath?: string,
  onReady?: () => void
): Promise<number> {
  const spec = buildOrcadServeProcessSpec(
    selection,
    args,
    userDataPath,
    baseEnv,
    webClientRoot,
    speechRecognizerDir,
    appImagePath
  )
  const spawnChild = shouldRedactSupervisedStdout(args.supervise === true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  if (isSupervisedSpawnHeld()) {
    return Promise.resolve(0)
  }
  const child = spawnChild(spec)
  if (onReady && args.supervise === true && !args.recipeJson) {
    const onMessage = (message: unknown): void => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === ORCAD_SUPERVISOR_READY_MESSAGE_TYPE
      ) {
        cleanup()
        onReady()
      }
    }
    const cleanup = (): void => {
      child.off('message', onMessage)
      child.off('exit', cleanup)
      child.off('close', cleanup)
    }
    child.on('message', onMessage)
    child.once('exit', cleanup)
    child.once('close', cleanup)
  }
  if (args.recipeJson) {
    return waitForRecipeJson(child)
  }
  return superviseRunningOrcadChild(spec, child, spawnChild)
}
