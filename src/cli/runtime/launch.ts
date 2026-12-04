import { spawn, type SpawnOptions } from 'node:child_process'
import { pinLaunchUserDataPath, resolveLaunchUserDataPath } from './profile/launch-user-data-path'
import { getMacAppBundlePath } from './serve/updates/mac-app-update-bundle'
import { isWindowsServeInstall } from './serve/updates/windows-serve-restart'
import { getPlatformUserDataPath } from './profile/metadata'
import { isSameUserDataPath } from '../../shared/remote-runtime/serve-supervisor/serve-user-data-path'
import { RuntimeClientError } from './connection/types'
import { BACKGROUND_OPEN_ARG } from '../../shared/app-lifecycle/launch/background-open-argv'
import {
  getExecutableAppArgs,
  resolveAppRoot,
  resolveForegroundOrcaExecutable,
  stripElectronRunAsNode
} from './orca-app-executable'
import {
  SERVE_RUNTIME_ELECTRON,
  SERVE_RUNTIME_ENV
} from '../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import { findBundledWebClientRoot } from '../../shared/web-client/bundled-web-client-root'
import { resolveLocalServeRuntime, serveWithOrcad } from './serve/startup/serve-orcad-launch'
import { findAppSpeechRecognizerDir } from './app-launch/serve-speech-recognizer'
import type { ServeOrcaAppArgs } from '../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { refuseIfProfileServed } from './serve/startup/serve-electron-preflight'
import { superviseServeService } from './serve/supervision/serve-supervised-service'
import { reexecThisServeUnderInitReaper } from './serve/startup/serve-pid1-init-reaper'
import {
  resolveAppImageBuildWatch,
  supervisedAppImageUpdate
} from './serve/updates/serve-appimage-update'
import { relocateThisServeSupervisor } from './serve/supervision/serve-supervisor-relocation'
import { noteServeSupervisorStart } from './serve/updates/serve-replaced-app-restart'
import { appImageEphemeralRootOf } from '../../shared/desktop-distribution/appimage/appimage-ephemeral-root'
import { openServeBundlePark } from '../../shared/remote-runtime/serve-supervisor/serve-bundle-park'
import { serveWithElectron } from './serve/startup/serve-electron-launch'

export function launchOrcaApp(): void {
  const overrideCommand = process.env.ORCA_OPEN_COMMAND
  if (typeof overrideCommand === 'string' && overrideCommand.trim().length > 0) {
    spawnDetached(overrideCommand, [], { shell: true })
    return
  }

  // Launch on the same profile whose metadata openOrca awaits.
  const userDataPath = resolveLaunchUserDataPath()
  const overrideExecutable = process.env.ORCA_APP_EXECUTABLE
  if (typeof overrideExecutable === 'string' && overrideExecutable.trim().length > 0) {
    const pinned = pinLaunchUserDataPath(
      [...getExecutableAppArgs(overrideExecutable), BACKGROUND_OPEN_ARG],
      stripElectronRunAsNode(process.env),
      userDataPath
    )
    spawnDetached(overrideExecutable, pinned.args, {
      ...getExecutableSpawnOptions(overrideExecutable),
      env: pinned.env
    })
    return
  }

  if (process.env.ELECTRON_RUN_AS_NODE === '1') {
    if (process.platform === 'darwin') {
      const appBundlePath = getMacAppBundlePath(process.execPath)
      if (appBundlePath) {
        // Launch the macOS bundle through Launch Services to preserve its app lifecycle.
        spawnDetached('open', getMacOpenArgs(appBundlePath, userDataPath), {
          env: stripElectronRunAsNode(process.env)
        })
        return
      }
    }

    const pinned = pinLaunchUserDataPath(
      [...getExecutableAppArgs(process.execPath), BACKGROUND_OPEN_ARG],
      stripElectronRunAsNode(process.env),
      userDataPath
    )
    spawnDetached(process.execPath, pinned.args, { env: pinned.env })
    return
  }

  throw new RuntimeClientError(
    'runtime_open_failed',
    'Could not determine how to launch Orca. Start Orca manually and try again.'
  )
}

/** Nondefault profiles need a new instance: open drops env and only new instances receive --args. -g keeps the user's app in front. */
export function getMacOpenArgs(appBundlePath: string, userDataPath: string): string[] {
  if (isSameUserDataPath(userDataPath, getPlatformUserDataPath())) {
    return ['-g', appBundlePath, '--args', BACKGROUND_OPEN_ARG]
  }
  return [
    '-g',
    '-n',
    appBundlePath,
    '--args',
    `--user-data-dir=${userDataPath}`,
    BACKGROUND_OPEN_ARG
  ]
}

function spawnDetached(command: string, args: string[], options: SpawnOptions): void {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    ...options
  })
  // Handle asynchronous spawn errors; openOrca reports startup failure via its timeout.
  child.once('error', () => {})
  child.unref()
}

export function serveOrcaApp(args: ServeOrcaAppArgs = {}): Promise<number> {
  // Install the PID 1 reaper before spawning so orphaned descendants are collected.
  reexecThisServeUnderInitReaper()
  noteServeSupervisorStart()
  const executable = resolveForegroundOrcaExecutable()
  // Runtime selection, orcad, and Electron must use the same profile.
  const userDataPath = resolveLaunchUserDataPath()
  if (args.supervise) {
    // Successful relocation replaces this process and never resolves.
    return relocateThisServeSupervisor(resolveAppRoot(), userDataPath).then(() => {
      let attempt = 0
      return superviseServeService({
        userDataPath,
        executable,
        appRoot: resolveAppRoot(),
        force: args.force === true,
        park: openServeBundlePark({ executable }),
        appImageUpdate: supervisedAppImageUpdate(executable, userDataPath, args.force === true),
        // --force overrides the brake once; later attempts use its updated state.
        runOnce: () =>
          serveOnce(
            executable,
            { ...args, force: args.force === true && attempt++ === 0 },
            userDataPath
          )
      })
    })
  }
  return serveOnce(executable, args, userDataPath)
}

function serveOnce(
  executable: string,
  args: ServeOrcaAppArgs,
  userDataPath: string
): Promise<number> {
  if (process.env[SERVE_RUNTIME_ENV] === SERVE_RUNTIME_ELECTRON) {
    return serveWithElectron(executable, args, userDataPath)
  }
  return serveWithSelectedRuntime(executable, args, userDataPath)
}

async function serveWithSelectedRuntime(
  executable: string,
  args: ServeOrcaAppArgs,
  userDataPath: string
): Promise<number> {
  const selection = await resolveLocalServeRuntime({
    executable,
    appRoot: resolveAppRoot(),
    userDataPath,
    usesAppUpdateHandoff:
      args.recipeJson !== true &&
      (getMacAppBundlePath(executable) !== null ||
        isWindowsServeInstall(executable, resolveAppRoot()))
  })
  if (selection.kind === 'orcad') {
    // Exit 3 waits for the profile owner; orcad’s exit 78 would count against the crash brake.
    const refusal = args.supervise ? await refuseIfProfileServed(args, userDataPath) : null
    if (refusal !== null) {
      return refusal
    }
    process.stderr.write(`[serve] running on orcad ${selection.version}\n`)
    return serveWithOrcad(
      selection,
      args,
      userDataPath,
      stripElectronRunAsNode(process.env),
      findBundledWebClientRoot(resolveAppRoot()),
      findAppSpeechRecognizerDir(resolveAppRoot()),
      servedAppImageForBrowser(executable)
    )
  }
  if (selection.reason) {
    process.stderr.write(`[serve] using Electron serve: ${selection.reason}\n`)
  }
  return serveWithElectron(executable, args, userDataPath)
}

/** The file, not the FUSE mount: it outlives this process and keeps its path across updates. */
function servedAppImageForBrowser(executable: string): string | undefined {
  // Extract-and-run means no FUSE here, so the file itself could not start.
  if (appImageEphemeralRootOf(executable)?.kind === 'extract') {
    return undefined
  }
  return resolveAppImageBuildWatch(executable)?.appImagePath
}

function getExecutableSpawnOptions(executable: string): Pick<SpawnOptions, 'shell'> {
  return process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable) ? { shell: true } : {}
}
