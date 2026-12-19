// Zero-dependency registry so runtime construction and lazy IPC registration can configure
// AI Vault session sources without eagerly importing scanner modules at startup.
export type AiVaultSessionSources = {
  getAdditionalCodexHomePaths?: () => readonly string[]
  getFolderWorkspacePathsById?: () => Readonly<Record<string, string>>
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

export function configureRuntimeAiVaultSessionSources(
  store: { getFolderWorkspaces?: () => readonly { id: string; folderPath: string }[] } | null,
  getAdditionalCodexHomePaths?: () => readonly string[]
): void {
  const getFolderWorkspacePathsById = store?.getFolderWorkspaces
    ? () => folderWorkspacePathsFromList(store.getFolderWorkspaces?.() ?? [])
    : undefined
  if (getAdditionalCodexHomePaths || getFolderWorkspacePathsById) {
    configureAiVaultSessionSources({ getAdditionalCodexHomePaths, getFolderWorkspacePathsById })
  }
}

/** Resume validation must use the same extra Codex homes that discovery lists. */
export function configuredAdditionalCodexHomePaths(): readonly string[] {
  return getAiVaultSessionSources().getAdditionalCodexHomePaths?.() ?? []
}
