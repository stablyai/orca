import { memo, useLayoutEffect, type RefObject } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { getTabPaneBodyDroppableId } from './useTabDragSplit'

/** Keeps dnd-kit droppable context updates out of TabGroupPanel so droppable churn does not re-render its strip. */
export const TabGroupBodyDroppable = memo(function TabGroupBodyDroppable({
  groupId,
  worktreeId,
  bodyNodeRef,
  setBodyDropRefRef
}: {
  groupId: string
  worktreeId: string
  bodyNodeRef: RefObject<HTMLDivElement | null>
  setBodyDropRefRef: RefObject<((node: HTMLDivElement | null) => void) | null>
}): null {
  const { setNodeRef } = useDroppable({
    id: getTabPaneBodyDroppableId(groupId),
    data: {
      kind: 'pane-body',
      groupId,
      worktreeId
    }
  })

  useLayoutEffect(() => {
    setBodyDropRefRef.current = setNodeRef
    setNodeRef(bodyNodeRef.current)
    return () => {
      if (setBodyDropRefRef.current === setNodeRef) {
        setBodyDropRefRef.current = null
      }
      setNodeRef(null)
    }
  }, [bodyNodeRef, setBodyDropRefRef, setNodeRef])

  return null
})
