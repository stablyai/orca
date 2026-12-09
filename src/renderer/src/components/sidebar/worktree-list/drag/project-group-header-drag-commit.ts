import {
  getProjectGroupTabOrderUpdatesForSidebarDrop,
  type ProjectGroupHeaderDragItem
} from './project-group-header-drop'
import type { ProjectGroupHeaderDragSession } from './project-group-header-drag-contract'
import type { RootProjectHeaderDrag } from './root-project-header-drop'

export function commitProjectGroupHeaderDragDrop(
  args: RootProjectHeaderDrag & {
    session: Pick<
      ProjectGroupHeaderDragSession,
      'rootProjectHeaderKeys' | 'groupId' | 'sidebarProjectGroupHeaderIds'
    >
    sidebarDropIndex: number
    projectGroupById: ReadonlyMap<string, ProjectGroupHeaderDragItem>
    onCommitProjectGroupTabOrder: (groupId: string, tabOrder: number) => void
    onCommitProjectGroupTabOrders?: (
      updates: readonly { groupId: string; tabOrder: number }[]
    ) => void
  }
): void {
  if (args.session.rootProjectHeaderKeys) {
    args.onCommitRootProjectOrder?.(
      args.session.rootProjectHeaderKeys,
      `group:${args.session.groupId}`,
      args.sidebarDropIndex
    )
    return
  }
  const updates = getProjectGroupTabOrderUpdatesForSidebarDrop({
    sidebarProjectGroupHeaderIds: args.session.sidebarProjectGroupHeaderIds,
    draggedGroupId: args.session.groupId,
    sidebarDropIndex: args.sidebarDropIndex,
    projectGroupById: args.projectGroupById
  })
  if (args.onCommitProjectGroupTabOrders) {
    args.onCommitProjectGroupTabOrders(updates)
    return
  }
  for (const update of updates) {
    args.onCommitProjectGroupTabOrder(update.groupId, update.tabOrder)
  }
}
