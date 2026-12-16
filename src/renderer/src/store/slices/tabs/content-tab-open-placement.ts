// Resolve placement like create: requested live group, anchor, active, then first/root; side opens carry their split, including window-only empty groups.

import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { NewGroupSplit } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { AppState } from '../../types'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { selectFolderWorkspaces } from '../../workspaces/catalog/workspace-record-fields'
import { resolveUnifiedTabCreatePlacement } from './tabs-create-placement'
import type { TabSplitTarget } from './tabs-slice-contract'

export type ContentTabOpenPlacement = {
  groupId: string
  afterTabId?: string
  split?: NewGroupSplit
}

export function contentTabOpenPlacement(
  state: AppState,
  worktreeId: string,
  tabId: string,
  request: {
    targetGroupId?: string
    afterTabId?: string
    split?: TabSplitTarget
    executionHostId?: ExecutionHostId
  }
): ContentTabOpenPlacement | null {
  if (request.split) {
    return {
      groupId: request.split.groupId ?? createBrowserUuid(),
      split: {
        besideGroupId: request.split.sourceGroupId,
        ...(request.split.besideLastGroupId
          ? { besideLastGroupId: request.split.besideLastGroupId }
          : {}),
        direction: request.split.splitDirection
      }
    }
  }
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const placement = resolveUnifiedTabCreatePlacement({
    groups,
    tabs: state.unifiedTabsByWorktree[worktreeId] ?? [],
    activeGroupId: state.activeGroupIdByWorktree[worktreeId],
    targetGroupId: request.targetGroupId,
    afterTabId: request.afterTabId,
    executionHostId: request.executionHostId,
    lookupWorktrees: () =>
      [
        ...(state.allWorktrees?.() ?? []),
        ...(selectFolderWorkspaces(state) ?? []).map(folderWorkspaceToWorktree)
      ].filter((worktree) => worktree.id === worktreeId)
  })
  const groupId = placement.groupId ?? groups[0]?.id ?? state.ensureWorktreeRootGroup?.(worktreeId)
  if (!groupId) {
    return null
  }
  return {
    groupId,
    ...(placement.anchorTabId ? { afterTabId: placement.anchorTabId } : {}),
    ...newGroupSplitOf(state, worktreeId, groupId, tabId)
  }
}
