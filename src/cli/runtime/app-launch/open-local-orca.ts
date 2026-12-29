import { readFile } from 'node:fs/promises'
import { hasErrorCode } from '#shared/errors/errno-code'
import { getQuitInstallMarkerPath } from '#shared/remote-runtime/bootstrap/quit-install-marker'
import type { CliStatusResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { launchOrcaApp } from '../launch'
import { isProcessRunning } from '../connection/runtime-pid-liveness'
import { RuntimeClientError, RuntimeRpcFailureError } from '../connection/types'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { sleep } from '#shared/timers/sleep'
import { resolveLaunchUserDataPath } from '../profile/launch-user-data-path'
import { readProvenProfileLockHolder } from './profile-lock-holder'
import { appCliName, isServerOnlyInstall } from './serve-app-launcher'

type ReadStatus = () => Promise<RuntimeRpcSuccess<CliStatusResult>>
type OpenWindowInBackground = (options: {
  timeoutMs: number
}) => Promise<RuntimeRpcSuccess<{ requested: boolean }>>

// The runtime only queues a window request; a stuck one must not hold `orca open` for a full RPC timeout.
const OPEN_WINDOW_RPC_TIMEOUT_MS = 5_000

export async function openLocalOrca(
  readStatus: ReadStatus,
  openWindowInBackground: OpenWindowInBackground,
  timeoutMs: number
): Promise<RuntimeRpcSuccess<CliStatusResult>> {
  const startedAt = Date.now()
  const userDataPath = resolveLaunchUserDataPath()
  let requested = false
  let quittingPid: number | null = null
  do {
    const status = await getStatusForOpen(readStatus)
    if (status !== undefined) {
      const windowStatus = status?.result.app.desktopWindowStatus
      // A blocked runtime cannot open a window; a second app would only hit its instance lock.
      if (windowStatus === 'blocked') {
        throwDesktopActivationBlocked()
      }
      const reachable = status?.result.runtime.reachable === true
      const down = !reachable && !status?.result.app.restarting
      if (!requested) {
        // Relaunching a running Orca would hand it the foreground, so ask it to show its own window.
        const asked = reachable && (await askToOpenWindow(openWindowInBackground))
        if (!asked && windowStatus !== 'available') {
          if (isServerOnlyInstall(process.env)) {
            throw new RuntimeClientError(
              'runtime_open_failed',
              `This is a server-only Orca install without a desktop app to open. Start the server with \`${appCliName(process.platform)} serve\`.`
            )
          }
          quittingPid = down ? readProvenProfileLockHolder(userDataPath) : null
          launchOrcaApp()
        }
        requested = true
      } else if (quittingPid !== null && !isProcessRunning(quittingPid)) {
        // A quitting Orca's instance lock refuses the first launch, so launch once more after it exits.
        if (
          down &&
          readProvenProfileLockHolder(userDataPath) === null &&
          !(await installsUpdateOnExit(userDataPath, quittingPid))
        ) {
          launchOrcaApp()
        }
        quittingPid = null
      }
      if (status && windowStatus === 'available') {
        return status
      }
    }
    await sleep(250)
  } while (Date.now() - startedAt < timeoutMs)

  throw new RuntimeClientError(
    'runtime_open_timeout',
    'Timed out waiting for an Orca desktop window. The runtime may still be running headlessly.'
  )
}

async function getStatusForOpen(
  readStatus: ReadStatus
): Promise<RuntimeRpcSuccess<CliStatusResult> | null | undefined> {
  try {
    return await readStatus()
  } catch (error) {
    if (error instanceof RuntimeClientError && !(error instanceof RuntimeRpcFailureError)) {
      if (error.code === 'runtime_unavailable') {
        return null
      }
      // The pipe can be published while startup work still holds the main thread.
      if (error.code === 'runtime_timeout') {
        return undefined
      }
    }
    throw error
  }
}

/** Launching then would run Orca inside the folder its installer is replacing. */
async function installsUpdateOnExit(userDataPath: string, pid: number): Promise<boolean> {
  try {
    return (await readFile(getQuitInstallMarkerPath(userDataPath), 'utf8')) === String(pid)
  } catch (error) {
    return !hasErrorCode(error, 'ENOENT')
  }
}

async function askToOpenWindow(openWindowInBackground: OpenWindowInBackground): Promise<boolean> {
  try {
    const response = await openWindowInBackground({ timeoutMs: OPEN_WINDOW_RPC_TIMEOUT_MS })
    return response.result.requested === true
  } catch {
    // Older runtimes lack the method; any failure falls back to relaunching, as open always did.
    return false
  }
}

function throwDesktopActivationBlocked(): never {
  throw new RuntimeClientError(
    'desktop_activation_blocked',
    'Orca is running headlessly and cannot open a desktop window on this runtime (for example, because it runs on its own virtual display or the persistent terminal provider is unavailable). Quit Orca normally and start the app again; do not use open -n.'
  )
}
