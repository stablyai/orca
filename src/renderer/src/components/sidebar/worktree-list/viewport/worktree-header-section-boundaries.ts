import {
  getRootProjectHeaderKey,
  getRootProjectHeaderOccurrenceKey
} from '../drag/root-project-header-drop'
import type { RenderRow } from '../listing/render-row'
import { getHeaderDragRepo } from '#shared/sidebar-list/row-types'

function findNextHeaderRenderRowIndex(rows: readonly RenderRow[], startIndex: number): number {
  for (let index = startIndex; index < rows.length; index++) {
    const row = rows[index]
    if (row?.type === 'header' || row?.type === 'host-header') {
      return index
    }
  }
  return rows.length
}

// Sections end at a row index, not an offset: only the virtualizer knows where rows really start.
// `rows.length` stands for the end of the list.
export function getRepoHeaderSectionEndRowByRepoId(
  rows: readonly RenderRow[]
): Map<string, number> {
  const endRowByRepoId = new Map<string, number>()
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    const repoId = row?.type === 'header' ? getHeaderDragRepo(row)?.id : undefined
    if (repoId) {
      endRowByRepoId.set(repoId, findNextHeaderRenderRowIndex(rows, index + 1))
    }
  }
  return endRowByRepoId
}

export function getProjectGroupHeaderSectionEndRowByGroupId(
  rows: readonly RenderRow[]
): Map<string, number> {
  const endRowByGroupId = new Map<string, number>()
  const pendingGroups: { groupId: string; depth: number }[] = []
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    if (row.type !== 'header' && row.type !== 'host-header') {
      continue
    }
    const depth =
      row.type === 'host-header' || (!row.repo && !row.projectGroup)
        ? Number.NEGATIVE_INFINITY
        : (row.projectGroupDepth ?? 0)
    while (pendingGroups.length > 0) {
      const pending = pendingGroups.at(-1)
      if (!pending || pending.depth < depth) {
        break
      }
      pendingGroups.pop()
      endRowByGroupId.set(pending.groupId, index)
    }
    if (row.type === 'header' && !row.repo && !row.repeated && row.projectGroup?.id) {
      const groupId = row.projectGroup.id
      endRowByGroupId.set(groupId, rows.length)
      pendingGroups.push({ groupId, depth: row.projectGroupDepth ?? 0 })
    }
  }
  return endRowByGroupId
}

export function getRootProjectHeaderSectionEndRowByKey(
  rows: readonly RenderRow[]
): Map<string, number> {
  const ends = new Map<string, number>()
  let pendingKey: string | undefined
  for (const [index, row] of rows.entries()) {
    const key = row.type === 'header' ? getRootProjectHeaderKey(row) : undefined
    const closesSection =
      key || row.type === 'host-header' || (row.type === 'header' && !row.repo && !row.projectGroup)
    if (closesSection) {
      if (pendingKey) {
        ends.set(pendingKey, index)
      }
      pendingKey =
        key && row.type === 'header'
          ? getRootProjectHeaderOccurrenceKey(key, row.hostId)
          : undefined
    }
  }
  if (pendingKey) {
    ends.set(pendingKey, rows.length)
  }
  return ends
}
