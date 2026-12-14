import { splitWorktreeId } from '../../../shared/worktree/id'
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

/** Where the install's anonymous id lives, for the bridge offline rollout. */
type WslLaunchSettings = { getSettings(): { telemetry?: { installId?: string } } }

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

/**
 * Windows launch: seeds the saved drive answers before the store loads, and returns the classifier
 * to run on the store's drive letters once it has, before any scan can read a project's drive.
 */
export async function loadWslMappedDriveStartup(
  userDataPath: string
): Promise<(store: WslMappedDriveLaunchStore & WslLaunchSettings) => Promise<void>> {
  if (process.platform !== 'win32') {
    return async () => undefined
  }
  const { installMainWslMappedDriveChecks } = await import('./wsl-mapped-drive-check-install')
  // Before any answer is seeded, so the first gated read already rechecks and re-verifies.
  installMainWslMappedDriveChecks()
  const { loadWslMappedDriveAnswers } = await import('./wsl-mapped-drive-answers-file')
  await loadWslMappedDriveAnswers(userDataPath)
  const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
  const { resolveWslBridgeOfflineForStore } =
    await import('../host-lifecycle/wsl-bridge-offline-rollout')
  return async (store) => {
    // The same saved rows bound the bridge's offline state, in main and in a backend core alike.
    // The install's answer too, before any project is covered.
    resolveWslBridgeOfflineForStore(store)
    setWslBridgeOfflineProjectRoots(() => wslBridgeOfflineProjectRoots(store))
    setFolderUpgradeBridgeOfflineCheck((path) => wslBridgeOfflineDistroOfPath(path) !== null)
    const { projects, others } = wslMappedDriveLaunchPaths(store)
    await classifyProjectDriveLetters(projects, others)
  }
}
