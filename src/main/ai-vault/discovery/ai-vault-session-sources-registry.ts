// Zero-dependency registry so runtime construction and lazy IPC registration can configure
// AI Vault session sources without eagerly importing scanner modules at startup.
import type { KnownWorkspaceStore } from './known-workspace-paths'

export type AiVaultSessionSources = {
  getAdditionalCodexHomePaths?: () => readonly string[]
  getFolderWorkspacePathsById?: () => Readonly<Record<string, string>>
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

export function configureRuntimeAiVaultSessionSources(
  store:
    | ({ getFolderWorkspaces?: () => readonly { id: string; folderPath: string }[] } & Partial<
        Pick<KnownWorkspaceStore, 'getRepos' | 'getAllWorktreeMeta'>
      > &
        Pick<KnownWorkspaceStore, 'getProjectHostSetups' | 'getAllWorktreeMetaForHost'>)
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
  if (getAdditionalCodexHomePaths || getFolderWorkspacePathsById) {
    configureAiVaultSessionSources({ getAdditionalCodexHomePaths, getFolderWorkspacePathsById })
  }
}
