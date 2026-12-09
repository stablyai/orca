/**
 * Main's WSL startup steps for the desktop backend core. With ORCA_DESKTOP_CORE_OWNER=backend main
 * skips its foundation, so the backend that loads the store runs them, in main's order around it.
 */
import type { WslMoveBrowserCookieCopyDependencies } from '../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import type { ProfileStateWslStartup } from '../orcad/profile-state/orcad-profile-state-startup'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { wslHostsGateOpen, wslHostsServing } from '../wsl/host-lifecycle/wsl-host-gate'

const sessionsNotReady = (): never => {
  throw new Error('wsl_move_browser_sessions_not_ready')
}

/**
 * Browser sessions live in main, so here a committed move's cookie copy stays pending: the store
 * fails without writing its ledger entry, and the rewrite retry backs off.
 */
export function backendWslMoveBrowserCookies(
  userDataPath: string
): WslMoveBrowserCookieCopyDependencies {
  return {
    userDataPath,
    sessionsReady: () => false,
    orcaProfileId: () => null,
    listEnvironments: () => [],
    listBrowserProfiles: () => [],
    resolveHostStorage: sessionsNotReady,
    bindHostPartition: sessionsNotReady,
    copyCookies: sessionsNotReady,
    flushCookies: sessionsNotReady
  }
}

export function createBackendWslStartup(userDataPath: string): ProfileStateWslStartup {
  return {
    async beforeDriveAnswers(profileId) {
      if (!wslHostsGateOpen()) {
        return
      }
      const { runPendingWslDriveUncConversions } =
        await import('../wsl/filesystem/wsl-drive-unc-conversion-startup')
      await runPendingWslDriveUncConversions({
        userDataPath,
        profileUserDataPath: getProfileUserDataPath(),
        profileId
      })
    },
    async beforeStore() {
      const { loadWslMoveFenceAndMovedChats } =
        await import('../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-startup')
      await loadWslMoveFenceAndMovedChats(userDataPath)
    },
    async afterDrives(store) {
      if (!wslHostsServing()) {
        return
      }
      const { startWslMoveStartup } =
        await import('../persistence/moving-wsl-projects/startup/wsl-move-startup')
      await startWslMoveStartup(userDataPath, store, backendWslMoveBrowserCookies(userDataPath))
    }
  }
}
