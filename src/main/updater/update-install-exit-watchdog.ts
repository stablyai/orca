import { app } from 'electron'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'
import { recordAgentSessionRuntimeEnd } from '../runtime/agent-session/records/agent-session-runtime-end-record'
import {
  clearRuntimeRestartMarker,
  writeRuntimeRestartMarker
} from '../runtime/rpc/server/runtime-restart-marker-file'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'

// Teardown (4 s) + store saves (2 s) stay 2 s under this bound on every platform so ShipIt,
// NSIS (22 s grace in config/nsis/orca-process-check.nsh), and AppImage are never stranded.
export const UPDATE_INSTALL_EXIT_TIMEOUT_MS = 8_000
export const WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS = UPDATE_INSTALL_EXIT_TIMEOUT_MS
// Older releases allowed up to 20 s to exit during an update; NSIS keeps its grace above that.
export const LEGACY_UPDATE_INSTALL_EXIT_TIMEOUT_MS = 20_000

export function updateInstallExitTimeoutMs(): number {
  return UPDATE_INSTALL_EXIT_TIMEOUT_MS
}

let exitTimer: ReturnType<typeof setTimeout> | null = null

export function armUpdateInstallExitWatchdog(timeoutMs = updateInstallExitTimeoutMs()): void {
  if (exitTimer) {
    return
  }
  // The install is committed, so CLI callers in surviving terminals should wait, not reopen Orca.
  const userDataPath = restartMarkerUserDataPath()
  if (userDataPath) {
    void writeRuntimeRestartMarker(userDataPath, 'update')
  }
  exitTimer = setTimeout(() => {
    recordUpdaterLifecycle(
      'install_exit_watchdog_fired',
      { timeoutMs },
      {
        level: 'warn',
        message: `Shutdown did not finish within ${timeoutMs}ms of committing the update install; forcing exit so the installer can relaunch`
      }
    )
    // Exit successfully so ShipIt/launchd can follow the normal relaunch path.
    recordAgentSessionRuntimeEnd('update')
    app.exit(0)
  }, timeoutMs)
  exitTimer.unref?.()
}

// Recovery resumes the app; an armed watchdog would kill the restored session.
export function disarmUpdateInstallExitWatchdog(): void {
  if (exitTimer) {
    clearTimeout(exitTimer)
    exitTimer = null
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
