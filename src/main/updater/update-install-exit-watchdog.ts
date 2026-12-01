import { app } from 'electron'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'
import { recordAgentSessionRuntimeEndAsync } from '../runtime/agent-session/records/agent-session-runtime-end-record'
import {
  clearRuntimeRestartMarker,
  writeRuntimeRestartMarker
} from '../runtime/rpc/server/runtime-restart-marker-file'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'

// Teardown (4 s) + store saves (2 s) stay 2 s under this bound on every platform so ShipIt,
// NSIS (22 s grace in config/nsis/orca-process-check.nsh), and AppImage are never stranded.
export const UPDATE_INSTALL_EXIT_TIMEOUT_MS = 8_000

let exitTimer: ReturnType<typeof setTimeout> | null = null
let exitGraceTimer: ReturnType<typeof setTimeout> | null = null
let watchdogGeneration = 0

export function armUpdateInstallExitWatchdog(timeoutMs = UPDATE_INSTALL_EXIT_TIMEOUT_MS): void {
  if (exitTimer || exitGraceTimer) {
    return
  }
  const generation = ++watchdogGeneration
  // The install is committed, so CLI callers in surviving terminals should wait, not reopen Orca.
  const userDataPath = restartMarkerUserDataPath()
  if (userDataPath) {
    void writeRuntimeRestartMarker(userDataPath, 'update')
  }
  exitTimer = setTimeout(() => {
    exitTimer = null
    if (watchdogGeneration !== generation) {
      return
    }
    recordUpdaterLifecycle(
      'install_exit_watchdog_fired',
      { timeoutMs },
      {
        level: 'warn',
        message: `Shutdown did not finish within ${timeoutMs}ms of committing the update install; forcing exit so the installer can relaunch`
      }
    )
    // Exit successfully so ShipIt/launchd can follow the normal relaunch path.
    const finishExit = (): void => {
      if (exitGraceTimer) {
        clearTimeout(exitGraceTimer)
        exitGraceTimer = null
      }
      if (watchdogGeneration === generation) {
        watchdogGeneration += 1
        app.exit(0)
      }
    }
    exitGraceTimer = setTimeout(finishExit, 1_000)
    exitGraceTimer.unref?.()
    void recordAgentSessionRuntimeEndAsync('update').finally(finishExit)
  }, timeoutMs)
  exitTimer.unref?.()
}

// Recovery resumes the app; an armed watchdog would kill the restored session.
export function disarmUpdateInstallExitWatchdog(): void {
  if (exitTimer || exitGraceTimer) {
    watchdogGeneration += 1
    if (exitTimer) {
      clearTimeout(exitTimer)
      exitTimer = null
    }
    if (exitGraceTimer) {
      clearTimeout(exitGraceTimer)
      exitGraceTimer = null
    }
    const userDataPath = restartMarkerUserDataPath()
    if (userDataPath) {
      void clearRuntimeRestartMarker(userDataPath)
    }
  }
}

// No app environment means no profile for a CLI to read.
function restartMarkerUserDataPath(): string | null {
  try {
    return getCanonicalUserDataPath()
  } catch {
    return null
  }
}
