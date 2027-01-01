import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { WORKSPACE_SESSION_DOMAINS } from './workspace-session-domains'

/** The profile domains a mutation changed; its save writes only their rows. */
export type ProfileSaveDomains = readonly string[]

export const WORKTREE_METADATA_DOMAINS = [
  'worktreeMeta',
  'worktreeMetaByIdentity',
  'worktreeIdentityAliases'
] as const

export const WORKSPACE_LINEAGE_DOMAINS = [
  'worktreeLineageById',
  'workspaceLineageByChildKey',
  'crossStoreLineageByChildKey'
] as const

/** Split domains a save sends as changed entries once the writer holds a copy: sessions by
 *  identity, worktree metadata and lineage rows by their JSON (save projections clone every row). */
export const PATCHED_SAVE_DOMAINS: readonly string[] = [
  ...WORKSPACE_SESSION_DOMAINS,
  'remoteLayoutSnapshots',
  ...WORKTREE_METADATA_DOMAINS,
  ...WORKSPACE_LINEAGE_DOMAINS
]
const PATCHED: ReadonlySet<string> = new Set(PATCHED_SAVE_DOMAINS)
const CONTENT_PATCHED: ReadonlySet<string> = new Set([
  ...WORKTREE_METADATA_DOMAINS,
  ...WORKSPACE_LINEAGE_DOMAINS
])

export function isPatchedSaveDomain(domain: string): boolean {
  return PATCHED.has(domain)
}

export function isContentPatchedSaveDomain(domain: string): boolean {
  return CONTENT_PATCHED.has(domain)
}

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

/** Subset of catalog domains that workspace-to-partition routing (`tryGetHostId`) actually reads. */
export const WORKSPACE_ROUTING_CATALOG_DOMAINS: readonly string[] = [
  'repos',
  'projects',
  'projectHostSetups',
  'projectGroups',
  'folderWorkspaces',
  'sshTargets'
]

/** Undefined means a whole save, which may have changed any catalog domain. */
export function savedWorkspaceCatalog(dirtyDomains: readonly string[] | undefined): boolean {
  return (
    dirtyDomains === undefined ||
    dirtyDomains.some((domain) => WORKSPACE_CATALOG_SAVE_DOMAINS.includes(domain))
  )
}

/** True when a store write touches a domain that can change workspace-to-partition routing. */
export function savedWorkspaceRoutingCatalog(
  dirtyDomains: readonly string[] | undefined,
  options?: { readonly preservesRoutingCatalog?: boolean }
): boolean {
  if (options?.preservesRoutingCatalog) {
    return false
  }
  return (
    dirtyDomains === undefined ||
    dirtyDomains.some((domain) => WORKSPACE_ROUTING_CATALOG_DOMAINS.includes(domain))
  )
}

/** True when a store write touches workspace catalog or worktree metadata (excluding external conversation links). */
export function savedWorkspaceMembershipState(
  dirtyDomains: readonly string[] | undefined,
  options?: { readonly onlyExternalConversationLinks?: boolean }
): boolean {
  if (options?.onlyExternalConversationLinks) {
    return false
  }
  return (
    savedWorkspaceCatalog(dirtyDomains) ||
    WORKTREE_METADATA_DOMAINS.some((domain) => dirtyDomains?.includes(domain))
  )
}

/** Repo writes also re-derive the project catalog compatibility rows. */
export const REPO_CATALOG_DOMAINS: readonly string[] = ['repos', 'projects', 'projectHostSetups']

/** Removing a project's non-session catalog, metadata, lineage and phone selections. */
export const REMOVE_PROJECT_NON_SESSION_DOMAINS: readonly string[] = [
  ...REPO_CATALOG_DOMAINS,
  'sparsePresetsByRepo',
  'retiredWorktreeNamesByRepo',
  ...WORKTREE_METADATA_DOMAINS,
  ...WORKSPACE_LINEAGE_DOMAINS,
  'mobileClientTabSelectionsByDeviceId'
]

/** Removing a folder workspace drops its sessions, lineage and phone selections. */
export const FOLDER_WORKSPACE_REMOVAL_DOMAINS: readonly string[] = [
  'folderWorkspaces',
  'workspaceLineageByChildKey',
  'crossStoreLineageByChildKey',
  ...WORKSPACE_SESSION_DOMAINS,
  'mobileClientTabSelectionsByDeviceId'
]

/** Pruning missing worktrees drops their metadata and lineage. */
export const WORKTREE_METADATA_PRUNE_DOMAINS: readonly string[] = [
  ...WORKTREE_METADATA_DOMAINS,
  ...WORKSPACE_LINEAGE_DOMAINS
]

/** A worktree locator move rewrites its metadata, lineage, sessions, phone selections and UI keys. */
export const WORKTREE_IDENTITY_MIGRATION_DOMAINS: readonly string[] = [
  ...WORKTREE_METADATA_PRUNE_DOMAINS,
  ...WORKSPACE_SESSION_DOMAINS,
  'mobileClientTabSelectionsByDeviceId',
  'terminalConversationCopies',
  'ui'
]

const USER_CHANGE_DOMAINS: ReadonlySet<string> = new Set([
  'settings',
  'ui',
  'onboarding',
  'bots',
  'projectGroups',
  ...REPO_CATALOG_DOMAINS,
  'sparsePresetsByRepo',
  'sshTargets',
  'folderWorkspaces',
  'worktreeMeta',
  'workspaceLineageByChildKey'
])

/** Whether a write may hold a person's choice; writers of mixed domains flag the ones that can't. */
export function savesUserChange(
  dirtyDomains: readonly string[] | undefined,
  options?: { readonly background?: boolean }
): boolean {
  return !options?.background && dirtyDomains?.some((d) => USER_CHANGE_DOMAINS.has(d)) === true
}

/** Workspace fields that agents, terminals and list ranking stamp all the time. */
export const BACKGROUND_WORKSPACE_FIELDS: ReadonlySet<string> = new Set([
  'lastActivityAt',
  'lastTerminalUseAt',
  'smartTier',
  'smartAt',
  'sortOrder',
  'isUnread',
  'externalConversations',
  'pushTarget'
] satisfies (keyof WorktreeMeta | keyof FolderWorkspace)[])

/** Window places, read marks and turn records, which change without anyone choosing them. */
export const BACKGROUND_UI_FIELDS: ReadonlySet<string> = new Set([
  'windowBounds',
  'windowMaximized',
  'windowFullScreen',
  'dashboardPopoutBounds',
  'petWindowAnchor',
  'acknowledgedAgentsByPaneKey',
  'botItemActivityMarks',
  'teammateActivityMarks',
  'threadRecords',
  'threadRecordsFloor'
] satisfies (keyof PersistedUIState)[])

/** True when an update sets none but these fields; an undefined value counts as not set. */
export function setsOnly(fields: ReadonlySet<string>, updates: object): boolean {
  return Object.entries(updates).every(([key, value]) => value === undefined || fields.has(key))
}
