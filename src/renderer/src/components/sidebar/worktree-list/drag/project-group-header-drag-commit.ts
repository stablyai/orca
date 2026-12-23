import {
  getProjectGroupTabOrderUpdatesForSidebarDrop,
  type ProjectGroupHeaderDragItem,
  type ProjectGroupTabOrderUpdate
} from './project-group-header-drop'
import type { ProjectGroupHeaderDragSession } from './project-group-header-drag-contract'
import type { RootProjectHeaderDrag } from './root-project-header-drop'

export function commitProjectGroupHeaderDragDrop(
  args: RootProjectHeaderDrag & {
    session: Pick<
      ProjectGroupHeaderDragSession,
      'groupId' | 'sidebarProjectGroupHeaderIds' | 'rootProjectHeaderKeys'
    >
    sidebarDropIndex: number
    projectGroupById: ReadonlyMap<string, ProjectGroupHeaderDragItem>
    onCommitProjectGroupTabOrder: (updates: readonly ProjectGroupTabOrderUpdate[]) => void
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
  if (updates.length > 0) {
    args.onCommitProjectGroupTabOrder(updates)
  }
}
