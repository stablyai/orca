import type { RenderRow } from '../listing/render-row'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import {
  isPinnedWorktreeRow,
  isWorkspaceItemRow,
  workspaceRowKey
} from '../listing/renderable-rows'
import { renderRowContainsWorktree } from './render-row-lookup'
import { getWorktreeOptionId } from '../rows/option-dom'

export function getRenderRowOptionId(
  row: RenderRow | undefined,
  _worktreeId?: string | null,
  _executionHostId?: ExecutionHostId
): string | undefined {
  if (!row) {
    return undefined
  }
  if (isWorkspaceItemRow(row)) {
    return getWorktreeOptionId(workspaceRowKey(row))
  }
  if ((row.type === 'header' && row.projectBot) || row.type === 'project-bot-chat') {
    return getWorktreeOptionId(row.key)
  }
  return undefined
}

export function getActiveDescendantOptionId(args: {
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
  primaryActiveRowKey?: string
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  renderRows: readonly RenderRow[]
  virtualItems: readonly { index: number }[]
}): string | undefined {
  if (args.activeWorktreeId === null) {
    return undefined
  }
  if (args.primaryActiveRowKey) {
    const primaryOptionId = getWorktreeOptionId(args.primaryActiveRowKey)
    for (const item of args.virtualItems) {
      const row = args.renderRows[item.index]
      if (
        row &&
        renderRowContainsWorktree(
          row,
          args.activeWorktreeId,
          args.activeWorkspaceExecutionHostId ?? undefined
        ) &&
        getRenderRowOptionId(
          row,
          args.activeWorktreeId,
          args.activeWorkspaceExecutionHostId ?? undefined
        ) === primaryOptionId
      ) {
        return primaryOptionId
      }
    }
  }
  let fallbackOptionId: string | undefined
  for (const item of args.virtualItems) {
    const row = args.renderRows[item.index]
    if (
      row &&
      renderRowContainsWorktree(
        row,
        args.activeWorktreeId,
        args.activeWorkspaceExecutionHostId ?? undefined
      )
    ) {
      const optionId = getRenderRowOptionId(
        row,
        args.activeWorktreeId,
        args.activeWorkspaceExecutionHostId ?? undefined
      )
      if (!optionId) {
        continue
      }
      if (
        args.pinnedDisplayPolicy === 'duplicate-in-groups' &&
        isWorkspaceItemRow(row) &&
        !isPinnedWorktreeRow(row)
      ) {
        return optionId
      }
      fallbackOptionId ??= optionId
    }
  }
  return fallbackOptionId
}
