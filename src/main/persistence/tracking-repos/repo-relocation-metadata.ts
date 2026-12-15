import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { DiffComment } from '../../../shared/file-review/diff-comment-types'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../shared/workspace/status/workspace-statuses'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { getWorkspaceAttachments } from '../../../shared/workspace-attachments/workspace-attachments'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { resolveAliasIdentityKey } from '../loading-store/worktree-metadata/worktree-identity-alias'
import { migrateLegacyWorktreeMetadata } from '../loading-store/worktree-metadata/worktree-identity-metadata'
import { mergeWorktreeMetaForWrite } from '../loading-store/worktree-metadata/worktree-meta-write-normalization'
import { ownsRawIdBucket } from '../loading-store/workspace-lineage/metadata-lineage-operations'

function mergeRows(kept: WorktreeMeta, incoming: WorktreeMeta, destination: string): WorktreeMeta {
  const notes = new Map<string, DiffComment>()
  for (const note of [...(kept.diffComments ?? []), ...(incoming.diffComments ?? [])]) {
    const previous = notes.get(note.id)
    if (
      !previous ||
      (note.updatedAt ?? note.createdAt) > (previous.updatedAt ?? previous.createdAt)
    ) {
      notes.set(note.id, { ...note, worktreeId: destination })
    }
  }
  const attachments = [...getWorkspaceAttachments(kept), ...getWorkspaceAttachments(incoming)]
  const conversations = new Map(
    [...(incoming.externalConversations ?? []), ...(kept.externalConversations ?? [])].map(
      (link) => [link.sessionId, link]
    )
  )
  const label = kept.displayName ? kept : incoming
  // Keep the destination instance and its lineage when two paths name the same checkout.
  return mergeWorktreeMetaForWrite(kept, {
    displayName: label.displayName,
    ...(label.displayNameIsPinned !== undefined
      ? { displayNameIsPinned: label.displayNameIsPinned }
      : {}),
    ...(kept.manualOrder === undefined && incoming.manualOrder !== undefined
      ? { manualOrder: incoming.manualOrder }
      : {}),
    ...((!kept.workspaceStatus || kept.workspaceStatus === DEFAULT_WORKSPACE_STATUS_ID) &&
    incoming.workspaceStatus
      ? { workspaceStatus: incoming.workspaceStatus }
      : {}),
    comment: [...new Set([kept.comment, incoming.comment].filter(Boolean))].join('\n\n'),
    isPinned: kept.isPinned || incoming.isPinned,
    isUnread: kept.isUnread || incoming.isUnread,
    lastActivityAt: Math.max(kept.lastActivityAt, incoming.lastActivityAt),
    priorWorktreeIds: [
      ...new Set([...(kept.priorWorktreeIds ?? []), ...(incoming.priorWorktreeIds ?? [])])
    ],
    ...(notes.size ? { diffComments: [...notes.values()] } : {}),
    ...(attachments.length ? { linkedItems: attachments } : {}),
    ...(conversations.size ? { externalConversations: [...conversations.values()] } : {})
  })
}

export function mergeRelocationMetadata(
  state: PersistedState,
  from: string,
  to: string,
  hostId: ExecutionHostId,
  retired: Set<string>
): void {
  const sourceAlias = composeWorktreeHostIdentity(hostId, from)
  const destinationAlias = composeWorktreeHostIdentity(hostId, to)
  migrateLegacyWorktreeMetadata(state, from, hostId)
  migrateLegacyWorktreeMetadata(state, to, hostId)
  const sourceKey = resolveAliasIdentityKey(state, sourceAlias)
  const destinationKey = resolveAliasIdentityKey(state, destinationAlias)
  const rows = state.worktreeMetaByIdentity
  if (!sourceKey || !destinationKey || !rows?.[sourceKey] || !rows[destinationKey]) {
    return
  }
  const merged = mergeRows(rows[destinationKey], rows[sourceKey], to)
  rows[destinationKey] = merged
  if (ownsRawIdBucket(state, hostWorktreeTarget({ id: to, hostId }))) {
    state.worktreeMeta[to] = merged
  }
  if (ownsRawIdBucket(state, hostWorktreeTarget({ id: from, hostId }))) {
    delete state.worktreeMeta[from]
  }
  delete state.worktreeIdentityAliases?.[sourceAlias]
  retired.add(sourceKey)
}
