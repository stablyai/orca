import { createStringListFingerprinter } from '../../../../../../shared/text/string-fingerprint'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'

export type RenderRow = HostSectionRow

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
  if (row.type === 'project-window-marker') {
    return row.key
  }
  if (row.type === 'project-chats') {
    return `chats:${row.key}`
  }
  return `wt:${row.rowKey}`
}

/** Each row key's index and a fingerprint of the key list, for restoring a virtual list's measurements. */
export function buildRenderRowKeyIndex(rows: readonly RenderRow[]) {
  const rowIndexByKey = new Map<string, number>()
  const fingerprint = createStringListFingerprinter()
  for (let index = 0; index < rows.length; index += 1) {
    const key = getRenderRowKey(rows[index])
    rowIndexByKey.set(key, index)
    fingerprint.push(key)
  }
  return { rowIndexByKey, restoreSignal: fingerprint.digest() }
}
