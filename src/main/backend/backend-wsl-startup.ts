/**
 * Main's WSL startup steps for the desktop backend core. With ORCA_DESKTOP_CORE_OWNER=backend main
 * skips its foundation, so the backend that loads the store runs them, in main's order around it.
 */
import type { WslMoveBrowserCookieCopyDependencies } from '../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import type { ProfileStateWslStartup } from '../orcad/profile-state/orcad-profile-state-startup'
import type { BackendWslMoveBrowserAction } from '#shared/backend/backend-runtime-contract'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import type { BackendBootstrap } from '#shared/backend/backend-service-contract'
import { finishJournaledProjectMoves } from '../startup/wsl-startup/journaled-project-moves'
import {
  isDistroWorktreeMoveSettled,
  listDistroWorktreeMoves
} from '../wsl/filesystem/distro-worktree-move/distro-worktree-move-journal'
import { listWslDriveUncConversionsForProfile } from '../wsl/filesystem/wsl-drive-unc-conversion-journal'
import {
  adoptWslHostsGate,
  wslHostsGateOpen,
  wslHostsServing
} from '../wsl/host-lifecycle/wsl-host-gate'

type CallBrowserHost = (params: {
  op: 'wslMoveBrowser'
  action: BackendWslMoveBrowserAction
}) => Promise<unknown>

export function backendWslMoveBrowserCookies(
  userDataPath: string,
  callHost: CallBrowserHost
): WslMoveBrowserCookieCopyDependencies {
  const call = async <Kind extends BackendWslMoveBrowserAction['kind']>(
    action: BackendWslMoveBrowserAction & { kind: Kind }
  ): Promise<Awaited<ReturnType<WslMoveBrowserCookieCopyDependencies[Kind]>>> => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private host dispatch returns the corresponding dependency's result.
    return (await callHost({ op: 'wslMoveBrowser', action })) as Awaited<
      ReturnType<WslMoveBrowserCookieCopyDependencies[Kind]>
    >
  }
  return {
    userDataPath,
    sessionsReady: () => call({ kind: 'sessionsReady' }),
    orcaProfileId: () => call({ kind: 'orcaProfileId' }),
    listEnvironments: () => listEnvironments(userDataPath),
    listBrowserProfiles: () => call({ kind: 'listBrowserProfiles' }),
    resolveHostStorage: (...args) => call({ kind: 'resolveHostStorage', args }),
    bindHostPartition: (...args) => call({ kind: 'bindHostPartition', args }),
    copyCookies: (...args) => call({ kind: 'copyCookies', args }),
    flushCookies: (...args) => call({ kind: 'flushCookies', args })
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

type MoveRestartReason = 'wsl-drive-conversion' | 'distro-worktree-move'

function pendingMoveRestart(
  userDataPath: string,
  profileId: string,
  coreReadyAt: number
): MoveRestartReason | undefined {
  try {
    if (
      wslHostsGateOpen() &&
      listWslDriveUncConversionsForProfile(userDataPath, profileId).some(
        ({ phase, createdAt }) => phase === 'prepared' && Date.parse(createdAt) > coreReadyAt
      )
    ) {
      return 'wsl-drive-conversion'
    }
  } catch (error) {
    console.warn('[wsl-drive-unc] Could not check for a pending conversion:', error)
  }
  // A branch can be between folders even with the gate closed.
  try {
    if (
      listDistroWorktreeMoves(userDataPath).some(
        (move) =>
          move.profileId === profileId &&
          !isDistroWorktreeMoveSettled(move) &&
          Date.parse(move.createdAt) > coreReadyAt
      )
    ) {
      return 'distro-worktree-move'
    }
  } catch (error) {
    console.warn('[wsl-move] Could not check for a pending worktree move:', error)
  }
  return undefined
}

/**
 * `progress` re-arms the supervisor's 30 s no-progress kill: before each step and each conversion
 * store, so a slow conversion or move pass reads as progress rather than a stuck startup.
 */
export function createBackendWslStartup(
  { paths, coreReadyAt }: Pick<BackendBootstrap, 'paths' | 'coreReadyAt'>,
  progress: (stage: string) => void,
  callHost: CallBrowserHost,
  restartToFinishMove: (reason: MoveRestartReason) => void
): ProfileStateWslStartup {
  const userDataPath = paths.userData
  return {
    async beforeDriveAnswers(profileId) {
      if (coreReadyAt !== undefined) {
        // A clock change can suppress a restart, but never allow a rewrite under live windows.
        const reason = pendingMoveRestart(userDataPath, profileId, coreReadyAt)
        if (reason) {
          restartToFinishMove(reason)
        }
        return
      }
      await finishJournaledProjectMoves(userDataPath, profileId, progress)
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
      const guardSurvivingWindows = async () => {
        // Until the window relay takes over, a surviving page cannot confirm a safe rewrite.
        const { setWslMoveReloadableWindows } =
          await import('../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold')
        const noop = () => {}
        setWslMoveReloadableWindows(() => [
          {
            isDestroyed: () => false,
            lockAndSave: async () => ({ saved: false, unsavedFiles: [] }),
            unsavedFiles: async () => [],
            unlock: noop,
            reload: noop,
            allowUnload: () => noop,
            onPageLeft: () => noop,
            onLoadedOrGone: () => noop
          }
        ])
      }
      if (coreReadyAt !== undefined) {
        await guardSurvivingWindows()
      }
      await startWslMoveStartup(
        userDataPath,
        store,
        backendWslMoveBrowserCookies(userDataPath, callHost)
      )
      // The bounded startup wait may finish before recovery, even on the first core.
      if (coreReadyAt === undefined) {
        await guardSurvivingWindows()
      }
    }
  }
}
