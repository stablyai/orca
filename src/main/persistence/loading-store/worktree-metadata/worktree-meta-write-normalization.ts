import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeStoredTaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { normalizeWorkspaceLinkedItem } from '../../../../shared/workspace-attachments/workspace-linked-item'
import { isWorkspaceLinkedItemSourceContextMatch } from '../../../../shared/workspace-attachments/workspace-linked-item-source-context'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../../shared/workspace/status/workspace-statuses'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import { normalizeGitHubPRSuppressionUpdate } from '../../../../shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceAttachmentMutation } from '../../../../shared/workspace-attachments/workspace-attachment-mutation'
import { normalizeWorkspaceAttachmentUpdate } from '../../../../shared/workspace-attachments/workspace-attachments'
import {
  applyDiffCommentWrite,
  type DiffCommentBaseMutation,
  type MobileDiffReviewBaseMutation
} from '../../../../shared/file-review/diff-comment-mutation'
import type {
  MobileDiffReviewFileState,
  MobileDiffReviewState
} from '../../../../shared/file-review/diff-comment-types'

/** Create-time write only; never persisted. A create at a reused path replaces the old row. */
export type WorktreeMetaCreateMutation = {
  replaceExisting?: true
}

export type WorktreeMetaUpdateInput = Partial<WorktreeMeta> &
  WorkspaceAttachmentMutation &
  DiffCommentBaseMutation &
  MobileDiffReviewBaseMutation &
  WorktreeMetaCreateMutation

type WorktreeMetaIdentity = {
  instanceId: string
  hostId: ExecutionHostId
}

// Use the serializer/loader default table so omitted fields rehydrate identically.
function createDefaultWorktreeMeta(): WorktreeMeta {
  return {
    ...WORKTREE_META_PERSISTED_DEFAULTS,
    instanceId: randomUUID(),
    displayName: '',
    comment: '',
    isUnread: false,
    sortOrder: Date.now(),
    lastActivityAt: 0,
    workspaceStatus: DEFAULT_WORKSPACE_STATUS_ID
  }
}

export function mergeWorktreeMetaForWrite(
  existing: WorktreeMeta | undefined,
  updates: WorktreeMetaUpdateInput,
  identity?: WorktreeMetaIdentity
): WorktreeMeta {
  const {
    diffCommentsBase: _diffCommentsBase,
    deliveredDiffCommentSnapshots,
    mobileDiffReviewBase: _mobileDiffReviewBase,
    replaceExisting,
    ...metaUpdates
  } = updates
  const base = replaceExisting ? undefined : existing
  if (metaUpdates.diffComments !== undefined || deliveredDiffCommentSnapshots !== undefined) {
    metaUpdates.diffComments = applyDiffCommentWrite(base?.diffComments, updates)
  }
  if (metaUpdates.mobileDiffReview !== undefined) {
    metaUpdates.mobileDiffReview = mergeMobileDiffReviewWrite(
      base?.mobileDiffReview,
      metaUpdates.mobileDiffReview,
      _mobileDiffReviewBase
    )
  }
  const normalizedUpdates = normalizeWorkspaceAttachmentUpdate(base, metaUpdates)
  const updated = {
    ...(base ?? createDefaultWorktreeMeta()),
    ...normalizeGitHubPRSuppressionUpdate(normalizedUpdates, base?.linkedPR),
    ...identity
  }
  const nextInstanceId = identity?.instanceId ?? metaUpdates.instanceId
  const rotatingInstance =
    Boolean(existing?.instanceId) &&
    Boolean(nextInstanceId) &&
    existing!.instanceId !== nextInstanceId
  for (const key of [
    'botOwner',
    'automationProvenance',
    'cliProvenance',
    'orchestrationProvenance'
  ] as const) {
    if (
      (rotatingInstance && metaUpdates[key] === undefined) ||
      (Object.hasOwn(metaUpdates, key) && metaUpdates[key] === undefined)
    ) {
      delete updated[key]
    }
  }
  updated.linkedWorkItem = normalizeWorkspaceLinkedItem(updated.linkedWorkItem)
  const sourceContext = normalizeStoredTaskSourceContext(updated.linkedTaskSourceContext)
  updated.linkedTaskSourceContext = isWorkspaceLinkedItemSourceContextMatch(
    updated.linkedWorkItem,
    sourceContext
  )
    ? sourceContext
    : null
  updated.instanceId ||= randomUUID()
  return updated
}

// A writer without a base snapshot replaces the whole state; with one, only its changed files apply.
function mergeMobileDiffReviewWrite(
  current: MobileDiffReviewState | undefined,
  requested: MobileDiffReviewState,
  base: MobileDiffReviewState | undefined
): MobileDiffReviewState {
  if (!base) {
    return requested
  }
  const files: Record<string, MobileDiffReviewFileState> = {}
  for (const [key, entry] of Object.entries(requested.files)) {
    files[key] =
      base.files[key] && isDeepStrictEqual(base.files[key], entry)
        ? (current?.files[key] ?? entry)
        : entry
  }
  return {
    version: requested.version,
    updatedAt: !isDeepStrictEqual(base.updatedAt, requested.updatedAt)
      ? requested.updatedAt
      : (current?.updatedAt ?? requested.updatedAt),
    completedAt: !isDeepStrictEqual(base.completedAt, requested.completedAt)
      ? requested.completedAt
      : (current?.completedAt ?? requested.completedAt),
    files
  }
}

let identityStampDefaults: WorktreeMeta | undefined

/** True for the empty row a scan stamps to give a checkout an identity: nothing saved beyond instance, host and sort order. */
export function isIdentityStampWorktreeMeta(meta: WorktreeMeta): boolean {
  // Built once: a fresh write also mints a UUID, and only its field defaults are compared.
  identityStampDefaults ??= mergeWorktreeMetaForWrite(undefined, {})
  const fresh: Readonly<Record<string, unknown>> = identityStampDefaults
  return Object.entries(meta).every(
    ([key, value]) =>
      key === 'instanceId' ||
      key === 'hostId' ||
      key === 'sortOrder' ||
      value === undefined ||
      isDeepStrictEqual(value, fresh[key])
  )
}
