/**
 * Main's WSL startup steps for the desktop backend core. With ORCA_DESKTOP_CORE_OWNER=backend main
 * skips its foundation, so the backend that loads the store runs them, in main's order around it.
 */
import type { WslMoveBrowserCookieCopyDependencies } from '../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import type { ProfileStateWslStartup } from '../orcad/profile-state/orcad-profile-state-startup'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { BackendBootstrap } from '../../shared/backend/backend-service-contract'
import {
  adoptWslHostsGate,
  wslHostsGateOpen,
  wslHostsServing
} from '../wsl/host-lifecycle/wsl-host-gate'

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
    captureHostEpoch: sessionsNotReady,
    readProfileEpoch: sessionsNotReady,
    snapshotPartitionGenerations: sessionsNotReady,
    readPartitionGeneration: sessionsNotReady,
    copyCookies: sessionsNotReady,
    flushCookies: sessionsNotReady
  }
}

/**
 * Main hands over its launch answer, so a backend restarted mid-run agrees with main. Only a main
 * that sent none (never, from this build) makes it read the disk as main's entry does.
 */
export async function configureBackendWslHostsGate(
  config: Pick<BackendBootstrap, 'wslHostsGate' | 'paths' | 'build' | 'isPackaged'>
): Promise<void> {
  if (config.wslHostsGate) {
    adoptWslHostsGate(config.wslHostsGate)
    return
  }
  const { configureWslHostsGateFromDisk } =
    await import('../wsl/host-lifecycle/wsl-host-gate-startup')
  await configureWslHostsGateFromDisk(config.paths.userData, config.build, {
    isPackaged: config.isPackaged
  })
}

/**
 * `progress` re-arms the supervisor's 30 s no-progress kill: before each step and each conversion
 * store, so a slow conversion or move pass reads as progress rather than a stuck startup.
 */
export function createBackendWslStartup(
  userDataPath: string,
  progress: (stage: string) => void
): ProfileStateWslStartup {
  return {
    async beforeDriveAnswers(profileId) {
      if (!wslHostsGateOpen()) {
        return
      }
      progress('wsl-drive-unc-conversion')
      const { runPendingWslDriveUncConversions } =
        await import('../wsl/filesystem/wsl-drive-unc-conversion-startup')
      await runPendingWslDriveUncConversions({
        userDataPath,
        profileUserDataPath: getProfileUserDataPath(),
        profileId,
        onProgress: () => progress('wsl-drive-unc-conversion')
      })
    },
    async beforeStore() {
      // Also gives the store load that follows its own 30 s, as the profile stage's ping did.
      progress('wsl-move-fence')
      const { loadWslMoveFenceAndMovedChats } =
        await import('../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-startup')
      await loadWslMoveFenceAndMovedChats(userDataPath)
    },
    async afterDrives(store) {
      if (!wslHostsServing()) {
        return
      }
      progress('wsl-move-startup')
      const { startWslMoveStartup } =
        await import('../persistence/moving-wsl-projects/startup/wsl-move-startup')
      await startWslMoveStartup(userDataPath, store, backendWslMoveBrowserCookies(userDataPath))
    }
  }
}
