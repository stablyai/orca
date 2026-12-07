import { fingerprintStringList } from '../../../../../../shared/text/string-fingerprint'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { ArchivedChatRenderRow } from '@/features/archived-worktree-chats/inject-archived-chat-rows'

export type RenderRow = HostSectionRow | ArchivedChatRenderRow

export function getRenderRowKey(row: RenderRow): string {
  if (row.type === 'host-header') {
    return `host:${row.hostId}`
  }
  if (row.type === 'header') {
    return row.hostId ? `hdr:${row.hostId}:${row.key}` : `hdr:${row.key}`
  }
  if (row.type === 'imported-worktrees-card') {
    return `imported:${row.key}`
  }
  if (row.type === 'new-external-worktrees-inbox') {
    return `inbox:${row.key}`
  }
  if (row.type === 'pending-creation') {
    return `pending:${row.creationId}`
  }
  if (row.type === 'folder-workspace') {
    return row.key
  }
  if (
    row.type === 'project-window-marker' ||
    row.type === 'archived-chats-toggle' ||
    row.type === 'archived-chat-item'
  ) {
    return row.key
  }
  return `wt:${row.rowKey}`
}

/** Each row key's index and a fingerprint of the key list, for restoring a virtual list's measurements. */
export function buildRenderRowKeyIndex(rows: readonly RenderRow[]) {
  const keys = rows.map(getRenderRowKey)
  return {
    rowIndexByKey: new Map(keys.map((key, index) => [key, index])),
    restoreSignal: fingerprintStringList(keys)
  }
}
