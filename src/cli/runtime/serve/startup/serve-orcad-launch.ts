/** The app selects the local serve runtime; the CLI runs that selection. */
import type { ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ORCAD_VERSION,
  ORCAD_VERSION_FILENAME
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { isBunAotExecutable } from '../../../../shared/runtime/bun-compiled-executable'
import { runProcess, spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { deleteEnvKeys } from '../../../../shared/runtime/install-sibling-require'
import {
  hasStrippedCaPolicy,
  ORCA_OS_CA_POLICY_SET_ENV
} from '../../../../shared/network/os-ca-policy'
import {
  ORCAD_LOCAL_SERVE_SELECTION_ENTRY,
  ORCAD_LOCAL_SERVE_SELECTION_FLAGS as FLAGS,
  SERVE_RUNTIME_ENV,
  parseServeRuntimeSelection,
  type ServeRuntimeSelection
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import { findBundledWebClientRoot } from '../../../../shared/web-client/bundled-web-client-root'
import { findAppSpeechRecognizerDir } from '../../app-launch/serve-speech-recognizer'
import { appLaunchEnv } from '../../orca-app-executable'
import { getMacAppBundlePath } from '../updates/mac-app-update-bundle'
import { resolveAppImageBuildWatch } from '../updates/serve-appimage-update'
import { appImageEphemeralRootOf } from '../../../../shared/desktop-distribution/appimage/appimage-ephemeral-root'
import { waitForRecipeJson } from './serve-recipe-json'
import { refuseIfProfileServed } from './serve-electron-preflight'
import { superviseForegroundServe } from '../updates/serve-update-supervisor'
import { isSupervisedSpawnHeld } from '../supervision/serve-supervised-stop'
import { redactingSpawn, shouldRedactSupervisedStdout } from './serve-pairing-redaction'
import {
  orcadServeArgs,
  type ServeOrcaAppArgs
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import {
  HOST_MALLOC_TUNABLES_ENV,
  hostMallocTunablesSpawnEnv
} from '../../../../shared/runtime/host-malloc-tunables'
import { ORCA_SERVE_APPIMAGE_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { SPEECH_RECOGNIZER_DIR_ENV } from '../../../../shared/speech/native-recognizer/speech-recognizer-package'
import {
  ORCA_SERVE_CANDIDATE_TXN_ENV,
  ORCA_SERVE_SUPERVISOR_IPC_ENV,
  ORCAD_SUPERVISOR_IPC_VERSION
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'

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
  // A compiled Bun AOT `orcad` binary cannot run BUN_BE_BUN=1 selection scripts and IS the server runtime itself.
  if (isBunAotExecutable() && options.executable === process.execPath) {
    let version = ORCAD_VERSION
    try {
      const diskVersion = readFileSync(
        join(dirname(process.execPath), ORCAD_VERSION_FILENAME),
        'utf8'
      ).trim()
      if (diskVersion) {
        version = diskVersion
      }
    } catch {
      // Fall back to compiled ORCAD_VERSION when `.version` is absent.
    }
    return { kind: 'orcad', runtime: process.execPath, entry: '', version }
  }
  const entry = join(options.appRoot, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
  const selectionEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) }
  deleteEnvKeys(selectionEnv, ['BUN_OPTIONS'])
  try {
    const result = await run({
      program: options.executable,
      args: [entry, FLAGS.userData, options.userDataPath, FLAGS.appRoot, options.appRoot],
      // Run from the executable's real OS directory (entry may live inside app.asar) so BUN_BE_BUN cannot autoload untrusted repo bunfig.toml/.env.
      cwd: dirname(options.executable),
      env: { ...selectionEnv, ELECTRON_RUN_AS_NODE: '1', BUN_BE_BUN: '1' },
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

/** What a supervisor that owns its child over IPC adds to the launch; absent, the launch is unchanged. */
export type OrcadSupervisorOwnership = {
  /** Set for an update candidate, which serves nothing until this cutover commits. */
  candidateTransactionId?: string
}

/** An older slot would leak the setting to user shells; a standalone (Bun) one has no use for it. */
function slotClaimsMallocTunables(entry: string): boolean {
  try {
    return (
      entry !== '' &&
      readFileSync(join(dirname(entry), 'daemon-entry.js')).includes(HOST_MALLOC_TUNABLES_ENV)
    )
  } catch {
    return false
  }
}

function hasFourKbPages(): boolean {
  if (process.arch === 'x64') {
    return true
  }
  try {
    const auxv = readFileSync('/proc/self/auxv')
    for (let at = 0; at + 16 <= auxv.length; at += 16) {
      // AT_PAGESZ
      if (auxv.readBigUInt64LE(at) === 6n) {
        return auxv.readBigUInt64LE(at + 8) === 4096n
      }
    }
  } catch {}
  return false
}

/** A standalone selection has an empty `entry`: the compiled orcad runs its embedded server. */
export function orcadServeProcessSpec(
  selection: Extract<ServeRuntimeSelection, { kind: 'orcad' }>,
  args: ServeOrcaAppArgs,
  userDataPath: string,
  baseEnv: NodeJS.ProcessEnv,
  webClientRoot?: string,
  speechRecognizerDir?: string,
  appImagePath?: string,
  supervisor?: OrcadSupervisorOwnership
): ProcessSpec {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    ...(slotClaimsMallocTunables(selection.entry)
      ? hostMallocTunablesSpawnEnv(baseEnv, hasFourKbPages())
      : {}),
    // The desktop's profile: its instance lock makes the two refuse each other.
    ORCA_USER_DATA: userDataPath,
    ORCA_VERSION: selection.version,
    // Always set: a value inherited from an Orca terminal would name another install's copy.
    [SPEECH_RECOGNIZER_DIR_ENV]: speechRecognizerDir ?? '',
    [ORCA_SERVE_APPIMAGE_ENV]: appImagePath ?? '',
    // A service manager restarts this server, so it must not run terminals that die with it.
    [ORCA_SERVE_SUPERVISED_ENV]: args.supervise === true ? '1' : '',
    // The child clears both on start, so nothing it launches inherits this supervisor.
    ...(supervisor
      ? {
          [ORCA_SERVE_SUPERVISOR_IPC_ENV]: ORCAD_SUPERVISOR_IPC_VERSION,
          [ORCA_SERVE_CANDIDATE_TXN_ENV]: supervisor.candidateTransactionId ?? ''
        }
      : {})
  }
  const inherited: ProcessSpec['stdio'] =
    args.recipeJson === true ? ['ignore', 'pipe', 'inherit'] : 'inherit'
  // Preserve stripped BUN_OPTIONS / parent execArgv CA policy as a boolean skip signal without replaying flags.
  if (hasStrippedCaPolicy(env, ['BUN_OPTIONS'], process.execArgv)) {
    env[ORCA_OS_CA_POLICY_SET_ENV] = '1'
  }
  // Inherited BUN_BE_BUN would run compiled orcad as a plain interpreter; BUN_OPTIONS still runs in compiled binaries.
  deleteEnvKeys(env, ['BUN_BE_BUN', 'BUN_OPTIONS'])
  return {
    program: selection.runtime,
    args: [...(selection.entry ? [selection.entry] : []), ...orcadServeArgs(args, webClientRoot)],
    detached: args.recipeJson === true,
    cwd: dirname(selection.entry || selection.runtime),
    stdio: supervisor ? ['inherit', 'inherit', 'inherit', 'ipc'] : inherited,
    env
  }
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
  /** orcad’s slot has no speech recognizer; use the app’s copy. */
  speechRecognizerDir?: string,
  appImagePath?: string,
  /** Given by a supervisor that settles this server's cutovers: it owns the child over IPC and is shown the process. */
  ownedBy?: { onChild: (child: ChildProcess) => void }
): Promise<number> {
  const spec = orcadServeProcessSpec(
    selection,
    args,
    userDataPath,
    baseEnv,
    webClientRoot,
    speechRecognizerDir,
    appImagePath,
    ownedBy ? {} : undefined
  )
  const spawnChild = shouldRedactSupervisedStdout(args.supervise === true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  if (isSupervisedSpawnHeld()) {
    return Promise.resolve(0)
  }
  const child = spawnChild(spec)
  ownedBy?.onChild(child)
  if (args.recipeJson) {
    return waitForRecipeJson(child)
  }
  return superviseForegroundServe({
    spec,
    spawnChild,
    child,
    handoffPath: null,
    expectedHandoff: null
  })
}

/** The AppImage file orcad borrows a browser from; extract-and-run leaves nothing it can execute. */
function serveAppImagePath(executable: string): string | undefined {
  return appImageEphemeralRootOf(executable)?.kind === 'extract'
    ? undefined
    : resolveAppImageBuildWatch(executable)?.appImagePath
}

/** Runs an already-selected orcad slot or resolves the local runtime, falling back to Electron. */
export async function serveSelectedOrcadRuntime(options: {
  executable: string
  appRoot: string
  args: ServeOrcaAppArgs
  userDataPath: string
  ownedBy?: { onChild: (child: ChildProcess) => void }
  selectedSlot?: Extract<ServeRuntimeSelection, { kind: 'orcad' }>
  serveElectron: () => Promise<number>
}): Promise<number> {
  const selection =
    options.selectedSlot ??
    (await resolveLocalServeRuntime({
      executable: options.executable,
      appRoot: options.appRoot,
      userDataPath: options.userDataPath,
      usesMacUpdateHandoff:
        options.args.recipeJson !== true && getMacAppBundlePath(options.executable) !== null
    }))
  if (selection.kind === 'orcad') {
    // Exit 3 waits for the profile owner; orcad’s exit 78 would count against the crash brake.
    const refusal = options.args.supervise
      ? await refuseIfProfileServed(options.args, options.userDataPath)
      : null
    if (refusal !== null) {
      return refusal
    }
    process.stderr.write(`[serve] running on orcad ${selection.version}\n`)
    return serveWithOrcad(
      selection,
      options.args,
      options.userDataPath,
      appLaunchEnv(),
      findBundledWebClientRoot(options.appRoot),
      findAppSpeechRecognizerDir(options.appRoot),
      serveAppImagePath(options.executable),
      options.ownedBy
    )
  }
  if (selection.reason) {
    process.stderr.write(`[serve] using Electron serve: ${selection.reason}\n`)
  }
  return options.serveElectron()
}

/** Loads the supervised orcad update controller; returns null if its module cannot be imported. */
export async function loadSupervisedOrcadUpdate(options: {
  executable: string
  appRoot: string
  userDataPath: string
  args: ServeOrcaAppArgs
  serve: (
    slot: Extract<ServeRuntimeSelection, { kind: 'orcad' }> | null,
    onChild: (child: ChildProcess) => void,
    appImageRelaunchTarget: string | null
  ) => Promise<number>
}) {
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    process.env[SERVE_RUNTIME_ENV] === 'electron'
  ) {
    return null
  }
  const mod = await import('../updates/serve-orcad-update-controller.js').catch(
    (error: unknown) => {
      process.stderr.write(`[serve] remote update controller unavailable: ${String(error)}\n`)
      return null
    }
  )
  if (!mod) {
    return null
  }
  return mod.createSupervisedOrcadUpdateForLaunch({
    arch: 'x64',
    appRoot: options.appRoot,
    userDataPath: options.userDataPath,
    args: options.args,
    baseEnv: appLaunchEnv(),
    webClientRoot: findBundledWebClientRoot(options.appRoot),
    speechRecognizerDir: findAppSpeechRecognizerDir(options.appRoot),
    appImagePath: serveAppImagePath(options.executable),
    serve: options.serve
  })
}
