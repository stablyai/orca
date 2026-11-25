import { WORKSPACE_SESSION_DOMAINS } from './workspace-session-domains'

/** The profile domains a mutation changed; its save writes only their rows. */
export type ProfileSaveDomains = readonly string[]

export const WORKTREE_METADATA_DOMAINS = [
  'worktreeMeta',
  'worktreeMetaByIdentity',
  'worktreeIdentityAliases'
] as const

/** Split domains a save sends as changed entries once the writer holds a copy: sessions by
 *  identity, worktree metadata rows by their JSON (save projections clone every row). */
export const PATCHED_SAVE_DOMAINS: readonly string[] = [
  ...WORKSPACE_SESSION_DOMAINS,
  ...WORKTREE_METADATA_DOMAINS
]
const PATCHED: ReadonlySet<string> = new Set(PATCHED_SAVE_DOMAINS)
const CONTENT_PATCHED: ReadonlySet<string> = new Set(WORKTREE_METADATA_DOMAINS)

export function isPatchedSaveDomain(domain: string): boolean {
  return PATCHED.has(domain)
}

export function isContentPatchedSaveDomain(domain: string): boolean {
  return CONTENT_PATCHED.has(domain)
}

export const WORKSPACE_LINEAGE_DOMAINS = [
  'worktreeLineageById',
  'workspaceLineageByChildKey',
  'workspaceLineageUncertaintyByChild',
  'crossStoreLineageByChildKey'
] as const

/** The three records the lineage child index groups; a save naming any of them drops the index. */
export const isLineageRecordDomain = (domain: string): boolean =>
  domain === 'worktreeLineageById' ||
  domain === 'workspaceLineageByChildKey' ||
  domain === 'crossStoreLineageByChildKey'

/** A workspace-row lineage write: the row, any cross-store record it replaces, and folder-edge uncertainty. */
export const WORKSPACE_LINEAGE_ROW_DOMAINS = [
  'workspaceLineageByChildKey',
  'crossStoreLineageByChildKey',
  'workspaceLineageUncertaintyByChild'
] as const

/** Records that carry sort stamps and unread flags: worktree metadata and folder workspaces. */
export const WORKSPACE_RECORD_DOMAINS: readonly string[] = [
  ...WORKTREE_METADATA_DOMAINS,
  'folderWorkspaces'
]

/** Repo, project, folder, lineage and SSH catalog domains; listeners read these as a catalog change. */
export const WORKSPACE_CATALOG_SAVE_DOMAINS: readonly string[] = [
  'repos',
  'projects',
  'projectHostSetups',
  'projectGroups',
  'folderWorkspaces',
  'folderWorkspaceDiffComments',
  ...WORKSPACE_LINEAGE_DOMAINS,
  'sparsePresetsByRepo',
  'retiredWorktreeNamesByRepo',
  'retiredWorktreeNamesByNamespace',
  'sshTargets',
  'sshTargetGenerationCounter',
  'deletedSshConfigAliases',
  'removedSshTargetTombstones',
  'sshPtyConsumerRecoveries',
  'orcadMigrationStagedCatalogs'
]

/** Undefined means a whole save, which may have changed any catalog domain. */
export function savedWorkspaceCatalog(dirtyDomains: readonly string[] | undefined): boolean {
  return (
    dirtyDomains === undefined ||
    dirtyDomains.some((domain) => WORKSPACE_CATALOG_SAVE_DOMAINS.includes(domain))
  )
}

/** Repo writes also re-derive the project catalog compatibility rows. */
export const REPO_CATALOG_DOMAINS: readonly string[] = ['repos', 'projects', 'projectHostSetups']

/** Removing a project prunes its workspaces' metadata, lineage, sessions and phone selections. */
export const REMOVE_PROJECT_DOMAINS: readonly string[] = [
  ...REPO_CATALOG_DOMAINS,
  'sparsePresetsByRepo',
  'retiredWorktreeNamesByRepo',
  ...WORKTREE_METADATA_DOMAINS,
  ...WORKSPACE_LINEAGE_DOMAINS,
  ...WORKSPACE_SESSION_DOMAINS,
  'mobileClientTabSelectionsByDeviceId'
]

/** Removing a folder workspace drops its sessions, lineage and phone selections. */
export const FOLDER_WORKSPACE_REMOVAL_DOMAINS: readonly string[] = [
  'folderWorkspaces',
  'workspaceLineageByChildKey',
  'workspaceLineageUncertaintyByChild',
  'crossStoreLineageByChildKey',
  ...WORKSPACE_SESSION_DOMAINS,
  'mobileClientTabSelectionsByDeviceId'
]

/** Pruning missing worktrees drops their metadata and lineage. */
export const WORKTREE_METADATA_PRUNE_DOMAINS: readonly string[] = [
  ...WORKTREE_METADATA_DOMAINS,
  ...WORKSPACE_LINEAGE_DOMAINS
]

/** Removing worktree metadata also drops its lineage and saved session tabs. */
export const WORKTREE_METADATA_REMOVAL_DOMAINS: readonly string[] = [
  ...WORKTREE_METADATA_PRUNE_DOMAINS,
  ...WORKSPACE_SESSION_DOMAINS
]

/** A worktree locator move rewrites its metadata, lineage, sessions, phone selections and UI keys. */
export const WORKTREE_IDENTITY_MIGRATION_DOMAINS: readonly string[] = [
  ...WORKTREE_METADATA_REMOVAL_DOMAINS,
  'mobileClientTabSelectionsByDeviceId',
  'ui'
]
