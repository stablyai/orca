// Zero-dependency registry so runtime construction and lazy IPC registration can configure
// AI Vault session sources without eagerly importing scanner modules at startup.
export type AiVaultSessionSources = {
  getAdditionalCodexHomePaths?: () => readonly string[]
  getFolderWorkspacePathsById?: () => Readonly<Record<string, string>>
  getTaskFolderRootsByWorkspaceId?: () => Readonly<Record<string, string>>
}

type TaskFolderWorktreeMetaEntry = {
  hostId?: string | null
  taskFolderRoot?: string | null
}

type RuntimeAiVaultSessionSourceStore = {
  getFolderWorkspaces?: () => readonly { id: string; folderPath: string }[]
  getAllWorktreeMeta?: () => Readonly<Record<string, TaskFolderWorktreeMetaEntry | undefined>>
  getAllWorktreeMetaForHost?: (
    executionHostId: 'local'
  ) => Readonly<Record<string, TaskFolderWorktreeMetaEntry | undefined>>
}

let sources: AiVaultSessionSources = {}

export function configureAiVaultSessionSources(next: AiVaultSessionSources): void {
  sources = next
}

export function getAiVaultSessionSources(): AiVaultSessionSources {
  return sources
}

export function resetAiVaultSessionSourcesForTests(): void {
  sources = {}
}

export function folderWorkspacePathsFromList(
  workspaces: readonly { id: string; folderPath: string }[]
): Record<string, string> {
  const paths: Record<string, string> = {}
  for (const workspace of workspaces) {
    if (!workspace.folderPath) {
      continue
    }
    paths[workspace.id] = workspace.folderPath
    paths[`folder:${workspace.id}`] = workspace.folderPath
  }
  return paths
}

export function taskFolderRootsFromWorktreeMeta(
  worktreeMeta: Readonly<Record<string, TaskFolderWorktreeMetaEntry | undefined>>
): Record<string, string> {
  const roots: Record<string, string> = {}
  for (const [workspaceId, meta] of Object.entries(worktreeMeta)) {
    if (!workspaceId || (meta?.hostId && meta.hostId !== 'local') || !meta?.taskFolderRoot) {
      continue
    }
    const root = meta.taskFolderRoot.trim()
    if (root) {
      roots[workspaceId] = root
    }
  }
  return roots
}

export function taskFolderRootsFromStore(
  store: Pick<RuntimeAiVaultSessionSourceStore, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'>
): Record<string, string> {
  const meta = store.getAllWorktreeMetaForHost?.('local') ?? store.getAllWorktreeMeta?.() ?? {}
  return taskFolderRootsFromWorktreeMeta(meta)
}

export function configureRuntimeAiVaultSessionSources(
  store: RuntimeAiVaultSessionSourceStore | null,
  getAdditionalCodexHomePaths?: () => readonly string[]
): void {
  const getFolderWorkspacePathsById = store?.getFolderWorkspaces
    ? () => folderWorkspacePathsFromList(store.getFolderWorkspaces?.() ?? [])
    : undefined
  const getTaskFolderRootsByWorkspaceId =
    store?.getAllWorktreeMetaForHost || store?.getAllWorktreeMeta
      ? () => taskFolderRootsFromStore(store)
      : undefined
  if (
    getAdditionalCodexHomePaths ||
    getFolderWorkspacePathsById ||
    getTaskFolderRootsByWorkspaceId
  ) {
    configureAiVaultSessionSources({
      getAdditionalCodexHomePaths,
      getFolderWorkspacePathsById,
      getTaskFolderRootsByWorkspaceId
    })
  }
}

/** Resume validation must use the same extra Codex homes that discovery lists. */
export function configuredAdditionalCodexHomePaths(): readonly string[] {
  return getAiVaultSessionSources().getAdditionalCodexHomePaths?.() ?? []
}
