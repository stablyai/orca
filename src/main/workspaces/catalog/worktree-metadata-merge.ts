import { pickAgentAccountPins } from '#shared/agent-accounts/agent-account-pin'
import { composeWorktreeId } from '#shared/worktree/id'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitWorktreeInfo, Worktree } from '#shared/worktree/types'
import { DEFAULT_WORKSPACE_STATUS_ID } from '#shared/workspace/status/workspace-statuses'
import { getLinkedWorkItemMetadata } from './worktree-linked-work-item-metadata'
import { normalizeWorkspaceCreatorProvenance } from '#shared/workspace/identity/workspace-creator-provenance'
import { createWorktreeIdentity } from '#shared/worktree/identity'
import { automaticWorktreeDisplayName } from '#shared/worktree/metadata/display-name-provenance'

type WorktreeDisplayName = Pick<Worktree, 'displayName' | 'displayNameMode'>

export function mergeWorktree(
  repoId: string,
  git: GitWorktreeInfo,
  meta: WorktreeMeta | undefined,
  defaultDisplayName?: string,
  precomputed?: { branchShort: string; automaticDisplayName: string }
): Worktree {
  const branchShort = precomputed?.branchShort ?? git.branch.replace(/^refs\/heads\//, '')
  const creatorProvenance = normalizeWorkspaceCreatorProvenance(meta?.creatorProvenance)
  const worktreeId = composeWorktreeId(repoId, git.path)
  const automaticDisplayName =
    precomputed?.automaticDisplayName ??
    automaticWorktreeDisplayName({
      branch: git.branch,
      projectName: defaultDisplayName,
      path: git.path
    })
  return {
    id: worktreeId,
    ...(meta?.instanceId && meta.hostId
      ? {
          identity: createWorktreeIdentity({
            worktreeId,
            executionHostId: meta.hostId,
            instanceId: meta.instanceId
          })
        }
      : {}),
    ...recordedFields(meta, ['instanceId']),
    repoId,
    ...recordedFields(meta, [
      'projectId',
      'hostId',
      'projectHostSetupId',
      'taskFolderId',
      'taskFolderRoot',
      'taskFolderMembers',
      'ephemeralVmCheckoutMode'
    ]),
    ...(creatorProvenance ? { creatorProvenance } : {}),
    ...gitCheckoutFields(git),
    ...worktreeDisplayName(meta, branchShort, automaticDisplayName),
    comment: meta?.comment || '',
    linkedIssue: meta?.linkedIssue ?? null,
    linkedPR: meta?.linkedPR ?? null,
    ...recordedFields(meta, ['suppressedGitHubPR']),
    linkedLinearIssue: meta?.linkedLinearIssue ?? null,
    linkedLinearIssueWorkspaceId: meta?.linkedLinearIssueWorkspaceId ?? null,
    linkedLinearIssueOrganizationUrlKey: meta?.linkedLinearIssueOrganizationUrlKey ?? null,
    ...getLinkedWorkItemMetadata(meta),
    isArchived: meta?.isArchived ?? false,
    isUnread: meta?.isUnread ?? false,
    isPinned: meta?.isPinned ?? false,
    sortOrder: meta?.sortOrder ?? 0,
    ...recordedFields(meta, ['manualOrder']),
    lastActivityAt: meta?.lastActivityAt ?? 0,
    ...(meta?.smartTier !== undefined ? { smartTier: meta.smartTier, smartAt: meta.smartAt } : {}),
    ...recordedFields(meta, [
      'lastTerminalUseAt',
      'createdAt',
      'createdWithAgent',
      'automationProvenance',
      'cliProvenance',
      'orchestrationProvenance',
      'botOwner',
      'pendingFirstAgentMessageRename',
      'firstAgentMessageRenameError'
    ]),
    ...(git.isSparse === true
      ? {
          sparseDirectories: meta?.sparseDirectories,
          sparseBaseRef: meta?.sparseBaseRef,
          sparsePresetId: meta?.sparsePresetId
        }
      : {}),
    ...recordedFields(meta, ['baseRef', 'pushTarget', 'reviewLinkBranch', 'priorWorktreeIds']),
    workspaceStatus: meta?.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID,
    ...pickAgentAccountPins(meta),
    diffComments: meta?.diffComments,
    mobileDiffReview: meta?.mobileDiffReview
  }
}

/** Omits a field with no saved value, so readers can tell it was never recorded. */
function recordedFields<K extends keyof WorktreeMeta>(
  meta: WorktreeMeta | undefined,
  fields: readonly K[]
): Partial<Pick<WorktreeMeta, K>> {
  const recorded: Partial<Pick<WorktreeMeta, K>> = {}
  if (meta) {
    for (const field of fields) {
      if (meta[field] !== undefined) {
        recorded[field] = meta[field]
      }
    }
  }
  return recorded
}

function gitCheckoutFields(git: GitWorktreeInfo): GitWorktreeInfo {
  return {
    path: git.path,
    head: git.head,
    branch: git.branch,
    isBare: git.isBare,
    ...(git.isSparse === true ? { isSparse: true } : {}),
    ...(git.locked === true ? { locked: true } : {}),
    ...(git.lockReason ? { lockReason: git.lockReason } : {}),
    ...(git.prunable === true ? { prunable: true } : {}),
    ...(git.prunableReason ? { prunableReason: git.prunableReason } : {}),
    ...(git.checkoutId ? { checkoutId: git.checkoutId } : {}),
    isMainWorktree: git.isMainWorktree,
    ...(git.removalError ? { removalError: git.removalError } : {}),
    ...(git.removing ? { removing: true } : {}),
    ...(git.removalRecorded ? { removalRecorded: true } : {})
  }
}

/** Automatic labels follow the live branch; persisted values are only authoritative when pinned. */
export function worktreeDisplayName(
  meta: WorktreeMeta | undefined,
  branchShort: string,
  automaticDisplayName: string
): WorktreeDisplayName {
  if (meta?.displayNameIsPinned === false) {
    return { displayName: automaticDisplayName, displayNameMode: 'automatic' }
  }
  const saved = meta?.displayName
  // CLI-created labels predate displayNameIsPinned but are still explicit names.
  const namedByCli =
    meta?.displayNameIsPinned === undefined && meta?.cliProvenance?.kind === 'created-by-cli'
  const renamed = Boolean(saved) && saved?.trim() !== branchShort
  return {
    displayName: saved || automaticDisplayName,
    displayNameMode:
      meta?.displayNameIsPinned === true || namedByCli || renamed ? 'fixed' : 'automatic'
  }
}
