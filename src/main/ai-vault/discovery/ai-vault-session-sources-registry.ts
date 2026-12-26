// Zero-dependency registry so runtime construction and lazy IPC registration can configure
// AI Vault session sources without eagerly importing scanner modules at startup.
import type { KnownWorkspaceStore } from './known-workspace-paths'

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
// Kept apart from `sources`: each handler registration replaces those, and only the runtime has the store.
let knownWorkspaceStore: KnownWorkspaceStore | null = null

/** The persisted repos and worktrees, read when a scan resolves launch-folder-relative stores. */
export function configureAiVaultKnownWorkspaceStore(store: KnownWorkspaceStore | null): void {
  knownWorkspaceStore = store
}

export function aiVaultKnownWorkspaceStore(): KnownWorkspaceStore | null {
  return knownWorkspaceStore
}

export function configureAiVaultSessionSources(next: AiVaultSessionSources): void {
  sources = next
}

export function getAiVaultSessionSources(): AiVaultSessionSources {
  return sources
}

export function resetAiVaultSessionSourcesForTests(): void {
  sources = {}
  knownWorkspaceStore = null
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
  store:
    | (Pick<RuntimeAiVaultSessionSourceStore, 'getFolderWorkspaces'> & Partial<KnownWorkspaceStore>)
    | null,
  getAdditionalCodexHomePaths?: () => readonly string[]
): void {
  const { getRepos, getAllWorktreeMeta } = store ?? {}
  if (store && getRepos && getAllWorktreeMeta) {
    configureAiVaultKnownWorkspaceStore({
      getRepos: () => store.getRepos?.() ?? [],
      getAllWorktreeMeta: () => store.getAllWorktreeMeta?.() ?? {},
      getProjectHostSetups: () => store.getProjectHostSetups?.() ?? [],
      getAllWorktreeMetaForHost: store.getAllWorktreeMetaForHost
        ? (hostId) => store.getAllWorktreeMetaForHost?.(hostId) ?? {}
        : undefined
    })
  }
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
