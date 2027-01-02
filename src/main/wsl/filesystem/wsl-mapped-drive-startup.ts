import { setWslMovedChatCatalog } from '../host-lifecycle/wsl-moved-chat-scope'
import { splitWorktreeId } from '#shared/worktree/id'
import type { WslBridgeHoldCatalog } from '../host-lifecycle/wsl-bridge-hold-project-roots'
import type { MainWslBridgeOfflineLaunch } from '../host-lifecycle/wsl-bridge-offline-main-resolve'
import type { WslHostsSetting } from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import {
  setWslBridgeOfflineProjectRoots,
  wslBridgeOfflineProjectRoots,
  type WslBridgeOfflineCatalog,
  wslBridgeOfflineDistroOfPath
} from '../host-lifecycle/wsl-bridge-offline'
import { setFolderUpgradeBridgeOfflineCheck } from '../../workspaces/catalog/folder-upgrade-worktree-path'

/** What a launch can read a project's drive for: repos, folders, worktrees and restored terminals. */
export type WslMappedDriveLaunchStore = WslBridgeOfflineCatalog & {
  getWorkspaceSession(): {
    tabsByWorktree?: Record<string, readonly { startupCwd?: string }[]>
  }
}

/** Reads a source that only adds unwaited letters; a bad one must not drop the projects' wait. */
function readOtherPaths(source: string, read: () => string[]): string[] {
  try {
    return read()
  } catch (error) {
    console.warn(`[wsl] Could not read saved ${source} paths to classify at startup:`, error)
    return []
  }
}

/**
 * Every saved path a launch may read, each one's drive letter classified first: projects and
 * folders (waited for, and a throw fails startup closed since an unread project stays ungated)
 * and worktree records and terminal tabs (classified without waiting, since a stale one can name a
 * drive long gone, and skipped with a warning if their source can't be read).
 */
export function wslMappedDriveLaunchPaths(store: WslMappedDriveLaunchStore): {
  projects: string[]
  others: string[]
} {
  const worktreePath = (id: string): string[] => {
    const path = splitWorktreeId(id)?.worktreePath
    return path ? [path] : []
  }
  const projects = [
    ...store.getRepos().map((repo) => repo.path),
    ...store.getFolderWorkspaces().map((folder) => folder.folderPath)
  ]
  const worktrees = readOtherPaths('worktree', () =>
    Object.keys(store.getAllWorktreeMeta()).flatMap(worktreePath)
  )
  const tabs = readOtherPaths('terminal tab', () =>
    Object.entries(store.getWorkspaceSession().tabsByWorktree ?? {}).flatMap(
      ([id, worktreeTabs]) => [
        ...worktreePath(id),
        ...worktreeTabs.flatMap((tab) => (tab.startupCwd ? [tab.startupCwd] : []))
      ]
    )
  )
  return { projects, others: [...worktrees, ...tabs] }
}

/** Desktop main's store: its settings hold the install id and the WSL hosts setting. */
type WslMainLaunchStore = WslMappedDriveLaunchStore &
  WslBridgeHoldCatalog & {
    getSettings?: () => WslHostsSetting & { telemetry?: { installId?: string } }
  }

/**
 * Windows launch: seeds the saved drive answers before the store loads, and returns the classifier
 * to run on the store's drive letters once it has, before any scan can read a project's drive.
 * `main`: set only by desktop main, the one launch whose store load decides the bridge
 * offline rollout (a backend or orcad core leaves it unset).
 */
export async function loadWslMappedDriveStartup(
  userDataPath: string,
  main?: Omit<MainWslBridgeOfflineLaunch, 'hostSetupFailed'> & {
    /** Holds for moves an older build stopped, which it kept no hold for. */
    noteStoppedMoves: () => Promise<void>
  }
): Promise<(store: WslMainLaunchStore) => Promise<void>> {
  if (process.platform !== 'win32') {
    return async () => undefined
  }
  const { installMainWslMappedDriveChecks } = await import('./wsl-mapped-drive-check-install')
  // Before any answer is seeded, so the first gated read already rechecks and re-verifies.
  installMainWslMappedDriveChecks()
  const { loadWslMappedDriveAnswers } = await import('./wsl-mapped-drive-answers-file')
  await loadWslMappedDriveAnswers(userDataPath)
  const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
  const { resolveMainWslBridgeOffline } =
    await import('../host-lifecycle/wsl-bridge-offline-main-resolve')
  const { loadWslHostSetupFailures } =
    await import('../host-lifecycle/setup-failures/wsl-host-setup-failures')
  const { wslBridgeHoldProjectRoots } =
    await import('../host-lifecycle/wsl-bridge-hold-project-roots')
  return async (store) => {
    // This install's offline answer first, before any project is covered.
    if (main && store.getSettings) {
      const holdBridge = loadWslHostSetupFailures(userDataPath, (except) =>
        wslBridgeHoldProjectRoots(store, except)
      )
      await resolveMainWslBridgeOffline(
        { getSettings: () => store.getSettings?.() ?? {} },
        {
          ...main,
          hostSetupFailed: async () => {
            await main.noteStoppedMoves()
            return await holdBridge()
          }
        }
      )
    }
    // The same saved rows bound the bridge's offline state, in main and in a backend core alike.
    setWslBridgeOfflineProjectRoots(() => wslBridgeOfflineProjectRoots(store))
    setWslMovedChatCatalog(store)
    setFolderUpgradeBridgeOfflineCheck((path) => wslBridgeOfflineDistroOfPath(path) !== null)
    const { projects, others } = wslMappedDriveLaunchPaths(store)
    await classifyProjectDriveLetters(projects, others)
  }
}
