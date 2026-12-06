import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { SERVE_RUNTIME_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import {
  SERVE_UPDATE_HANDOFF_PATH_ENV,
  getServeUpdateHandoffPath
} from '../../../../shared/remote-runtime/serve-supervisor/serve-update-handoff'
import { pinServeUserDataPath } from '../../profile/launch-user-data-path'
import { foregroundServeIsolatedProfileSwitches } from '../../../../shared/app-lifecycle/launch/electron-isolated-profile-switches'
import { headlessServeOzonePlatformSwitches } from '../../../../shared/app-lifecycle/launch/headless-serve-ozone-platform'
import { getMacAppBundlePath } from '../updates/mac-app-update-bundle'
import {
  WINDOWS_SERVE_RESTART_ENV,
  WINDOWS_SERVE_RESUME_PID_ENV,
  isWindowsServeInstall,
  prepareWindowsServeRestart
} from '../updates/windows-serve-restart'
import { readOrcaCliVersion } from '../../../cli-version'
import {
  readServeUpdateHandoffSync,
  resumeInterruptedServeUpdate,
  superviseForegroundServe
} from '../updates/serve-update-supervisor'
import {
  getExecutableAppArgs,
  resolveAppChildCwd,
  resolveAppRoot,
  stripElectronRunAsNode
} from '../../orca-app-executable'
import {
  serveOptionArgs,
  type ServeOrcaAppArgs
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { waitForRecipeJson } from './serve-recipe-json'
import { preflightElectronServe, recordElectronServeStartupAbort } from './serve-electron-preflight'
import { MacServeStartupAbortError } from './serve-signal-exit-diagnostic'
import { restartThisServeSupervisorIfReplaced } from '../updates/serve-replaced-app-restart'
import { isSupervisedSpawnHeld } from '../supervision/serve-supervised-stop'
import {
  redactingSpawn,
  shouldRedactSupervisedStdout,
  type ServeSpawnChild
} from './serve-pairing-redaction'

const STARTUP_ABORT_MS = 30_000

export function serveWithElectron(
  executable: string,
  args: ServeOrcaAppArgs,
  userDataPath: string
): Promise<number> {
  const preflight = preflightElectronServe(args, userDataPath)
  if (preflight === null) {
    return spawnElectronServe(executable, args, userDataPath)
  }
  return Promise.resolve(preflight).then(
    (refusal) => refusal ?? spawnElectronServe(executable, args, userDataPath)
  )
}

async function spawnElectronServe(
  executable: string,
  args: ServeOrcaAppArgs,
  userDataPath: string
): Promise<number> {
  const pinned = pinServeUserDataPath(
    getExecutableAppArgs(executable),
    stripElectronRunAsNode(process.env),
    userDataPath
  )
  const childArgs = pinned.args
  childArgs.push('--serve', ...serveOptionArgs(args, '--serve-'))
  // Isolated profiles need keychain bypass to avoid blocking readiness on authorization (#25453).
  childArgs.push(...foregroundServeIsolatedProfileSwitches())
  childArgs.push(...headlessServeOzonePlatformSwitches(process.platform))
  const windowsRestart =
    !args.supervise &&
    args.recipeJson !== true &&
    isWindowsServeInstall(executable, resolveAppRoot())
      ? await prepareWindowsServeRestart(executable, userDataPath).catch((error: unknown) => {
          process.stderr.write(`[serve] Windows update restart unavailable: ${String(error)}\n`)
          return null
        })
      : null
  const handoffPath =
    args.recipeJson !== true && (windowsRestart || getMacAppBundlePath(executable))
      ? getServeUpdateHandoffPath(userDataPath)
      : null
  const childEnv = pinned.env
  delete childEnv[SERVE_UPDATE_HANDOFF_PATH_ENV]
  delete childEnv[WINDOWS_SERVE_RESTART_ENV]
  if (childEnv[WINDOWS_SERVE_RESUME_PID_ENV]) {
    delete childEnv[SERVE_RUNTIME_ENV]
  }
  delete childEnv[WINDOWS_SERVE_RESUME_PID_ENV]
  if (handoffPath) {
    childEnv[SERVE_UPDATE_HANDOFF_PATH_ENV] = handoffPath
  }
  const spec: ProcessSpec = {
    program: executable,
    args: childArgs,
    detached: args.recipeJson === true,
    cwd: resolveAppChildCwd(userDataPath),
    stdio:
      args.recipeJson === true
        ? ['ignore', 'pipe', 'inherit']
        : handoffPath
          ? ['inherit', 'inherit', 'inherit', 'ipc']
          : 'inherit',
    env: childEnv
  }
  const spawnServer: ServeSpawnChild = shouldRedactSupervisedStdout(args.supervise === true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  // Check before every spawn after stop/park gates; overrides are not replaced by app updates.
  const spawnServeChild: ServeSpawnChild =
    handoffPath && !windowsRestart && executable === process.execPath
      ? (childSpec) => {
          restartThisServeSupervisorIfReplaced(resolveAppRoot())
          return spawnServer(childSpec)
        }
      : spawnServer
  const interruptedHandoff = handoffPath ? readServeUpdateHandoffSync(handoffPath) : null
  const expectedHandoff =
    interruptedHandoff?.phase === 'install-requested' ? interruptedHandoff : null
  if (expectedHandoff && !windowsRestart) {
    // Node mode avoids NSRunningApplication registration, retaining launchd ownership during ShipIt swaps.
    return resumeInterruptedServeUpdate({
      spec,
      spawnChild: spawnServeChild,
      handoffPath: handoffPath!,
      handoff: expectedHandoff
    })
  }
  try {
    if (isSupervisedSpawnHeld()) {
      return 0
    }
    if (
      expectedHandoff &&
      process.env[WINDOWS_SERVE_RESUME_PID_ENV] !== String(expectedHandoff.servingPid)
    ) {
      windowsRestart?.resume(expectedHandoff.servingPid)
      process.stderr.write(
        `[serve] waiting for Orca ${expectedHandoff.targetVersion} to finish installing\n`
      )
      return 0
    }
    if (expectedHandoff && expectedHandoff.targetVersion !== readOrcaCliVersion()) {
      throw new Error(`Installed CLI does not report Orca ${expectedHandoff.targetVersion}.`)
    }
    const child = spawnServeChild(spec)
    windowsRestart?.supervise(child)
    const spawnedAt = Date.now()
    if (args.recipeJson) {
      return await waitForRecipeJson(child)
    }
    return await superviseForegroundServe({
      spec,
      spawnChild: spawnServeChild,
      child,
      handoffPath,
      expectedHandoff,
      externalWindowsRestart: Boolean(windowsRestart)
    }).catch((error: unknown) => {
      if (error instanceof MacServeStartupAbortError && Date.now() - spawnedAt < STARTUP_ABORT_MS) {
        recordElectronServeStartupAbort(userDataPath, error.message)
      }
      throw error
    })
  } finally {
    windowsRestart?.release()
  }
}
