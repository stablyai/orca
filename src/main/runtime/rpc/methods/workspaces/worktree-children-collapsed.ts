import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { WorktreeSetChildrenCollapsed } from '#shared/rpc-contract/workspaces/worktree-params'
import { getWorktreeLineageGroupKey } from '#shared/sidebar-list/sections/group-keys'
import type { RuntimeWorktreeRecord } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { setCollapsedSection } from '../../../client/settings/workspace-view-collapse-writes'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../core'

function childrenTarget(row: RuntimeWorktreeRecord) {
  if (
    !row.hostId ||
    parseRoutableExecutionHostId(row.hostId)?.id !== row.hostId ||
    (row.identity && row.identity.executionHostId !== row.hostId)
  ) {
    return undefined
  }
  return { key: getWorktreeLineageGroupKey(row), hostId: row.hostId }
}

export function childrenCollapsedProjection(
  context: RpcContext,
  requested: boolean | undefined
): ((row: RuntimeWorktreeRecord) => RuntimeWorktreeRecord) | undefined {
  const scope = context.callerScope?.kind
  if (!requested || scope === 'bot-share' || scope === 'mobile') {
    return undefined
  }
  const groups = context.runtime.peekStore()?.getUI?.().collapsedGroups
  if (!groups) {
    return undefined
  }
  const collapsed = new Set(groups)
  return (row) => {
    const target = childrenTarget(row)
    return target ? { ...row, childrenCollapsed: collapsed.has(target.key) } : row
  }
}

export const WORKTREE_SET_CHILDREN_COLLAPSED_METHOD = defineMethod({
  name: 'worktree.setChildrenCollapsed',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorktreeSetChildrenCollapsed,
  handler: async ({ worktree, collapsed, opId }, { runtime }) => {
    const row = await runtime.showManagedWorktree(worktree, undefined, { matchFolders: true })
    const target = childrenTarget(row)
    if (!target) {
      throw new InvalidArgumentError('Cannot determine the workspace host. Refresh and try again.')
    }
    const result = setCollapsedSection(runtime, runtime.parts.sidebar.collapseWriteOrder, {
      key: target.key,
      collapsed,
      opId
    })
    return { worktreeId: row.id, hostId: target.hostId, childrenCollapsed: result.collapsed }
  }
})
