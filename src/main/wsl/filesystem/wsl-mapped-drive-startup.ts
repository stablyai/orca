import { splitWorktreeId } from '../../../shared/worktree/id'

/** What a launch can read a project's drive for: repos, folders, worktrees and restored terminals. */
export type WslMappedDriveLaunchStore = {
  getRepos(): readonly { path: string }[]
  getFolderWorkspaces(): readonly { folderPath: string }[]
  getAllWorktreeMeta(): Record<string, unknown>
  getWorkspaceSession(): {
    tabsByWorktree?: Record<string, readonly { startupCwd?: string }[]>
  }
}

/**
 * Every saved path a launch may read, each one's drive letter classified first: projects and
 * folders (waited for) and worktree records and terminal tabs (classified without waiting, since a
 * stale one can name a drive long gone).
 */
export function wslMappedDriveLaunchPaths(store: WslMappedDriveLaunchStore): {
  projects: string[]
  others: string[]
} {
  const worktreePath = (id: string): string[] => {
    const path = splitWorktreeId(id)?.worktreePath
    return path ? [path] : []
  }
  const tabs = Object.entries(store.getWorkspaceSession().tabsByWorktree ?? {})
  return {
    projects: [
      ...store.getRepos().map((repo) => repo.path),
      ...store.getFolderWorkspaces().map((folder) => folder.folderPath)
    ],
    others: [
      ...Object.keys(store.getAllWorktreeMeta()).flatMap(worktreePath),
      ...tabs.flatMap(([id, worktreeTabs]) => [
        ...worktreePath(id),
        ...worktreeTabs.flatMap((tab) => (tab.startupCwd ? [tab.startupCwd] : []))
      ])
    ]
  }
}

/**
 * Windows launch: seeds the saved drive answers before the store loads, and returns the classifier
 * to run on the store's drive letters once it has, before any scan can read a project's drive.
 * The classifier never throws, so neither main's nor a backend core's startup can fail on it.
 */
export async function loadWslMappedDriveStartup(
  userDataPath: string
): Promise<(store: WslMappedDriveLaunchStore) => Promise<void>> {
  if (process.platform !== 'win32') {
    return async () => undefined
  }
  const { installMainWslMappedDriveChecks } = await import('./wsl-mapped-drive-check-install')
  // Before any answer is seeded, so the first gated read already rechecks and re-verifies.
  installMainWslMappedDriveChecks()
  const { loadWslMappedDriveAnswers } = await import('./wsl-mapped-drive-answers-file')
  await loadWslMappedDriveAnswers(userDataPath)
  const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
  return async (store) => {
    try {
      const { projects, others } = wslMappedDriveLaunchPaths(store)
      await classifyProjectDriveLetters(projects, others)
    } catch (error) {
      // A bad saved path would fail every launch the same way; seeded answers and rechecks still gate.
      console.warn('[wsl] Could not classify project drive letters at startup:', error)
    }
  }
}
