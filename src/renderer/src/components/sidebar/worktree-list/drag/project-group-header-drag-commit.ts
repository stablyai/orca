import { getHeaderOrderForSidebarDrop } from './project-group-header-drop'
import type { ProjectGroupHeaderDragSession } from './project-group-header-drag-contract'
import type { RootProjectHeaderDrag } from './root-project-header-drop'

export function commitProjectGroupHeaderDragDrop(
  args: RootProjectHeaderDrag & {
    session: Pick<
      ProjectGroupHeaderDragSession,
      'groupId' | 'sidebarProjectGroupHeaderIds' | 'rootProjectHeaderKeys'
    >
    sidebarDropIndex: number
    onCommitHeaderOrder: (orderedIds: readonly string[], draggedId: string) => void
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
  const orderedIds = getHeaderOrderForSidebarDrop({
    sidebarProjectGroupHeaderIds: args.session.sidebarProjectGroupHeaderIds,
    draggedGroupId: args.session.groupId,
    sidebarDropIndex: args.sidebarDropIndex
  })
  if (orderedIds.length > 0) {
    args.onCommitHeaderOrder(orderedIds, args.session.groupId)
  }
}
