import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragMoveEvent
} from '@dnd-kit/core'
import TabGroupDropOverlay from '../tab-group/drag/TabGroupDropOverlay'
import TabPaneColumnSplitDragOverlay from '../tab-group/drag/TabPaneColumnSplitDragOverlay'
import { chatSplitReferenceSchema } from './chat-split-reference'
import {
  commitChatSplitDrop,
  resolveChatSplitDropTarget,
  type ChatSplitDropTarget
} from './chat-split-drop-target'
import { useChatSplitProjectDrag } from './use-chat-split-project-drag'

function resolveTarget(event: DragMoveEvent): ChatSplitDropTarget | null {
  const reference = chatSplitReferenceSchema.safeParse(event.active.data.current?.reference)
  const pointer = event.activatorEvent
  if (!reference.success || !event.over || !('clientX' in pointer) || !('clientY' in pointer)) {
    return null
  }
  const rect = new DOMRect(
    event.over.rect.left,
    event.over.rect.top,
    event.over.rect.width,
    event.over.rect.height
  )
  return resolveChatSplitDropTarget(reference.data, String(event.over.id), rect, {
    x: Number(pointer.clientX) + event.delta.x,
    y: Number(pointer.clientY) + event.delta.y
  })
}

export function ChatSplitDragScope({ children }: { children: ReactNode }): React.JSX.Element {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const [target, setTarget] = useState<ChatSplitDropTarget | null>(null)
  useChatSplitProjectDrag(setTarget)
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragMove={(event) => setTarget(resolveTarget(event))}
      onDragOver={(event) => setTarget(resolveTarget(event))}
      onDragCancel={() => setTarget(null)}
      onDragEnd={(event) => {
        const drop = resolveTarget(event)
        setTarget(null)
        if (!drop) {
          return
        }
        commitChatSplitDrop(drop)
      }}
    >
      {children}
      {target ? (
        target.zone === 'center' ? (
          createPortal(
            <div
              aria-hidden="true"
              className="pointer-events-none fixed z-[10001]"
              style={{
                left: target.rect.left,
                top: target.rect.top,
                width: target.rect.width,
                height: target.rect.height
              }}
            >
              <TabGroupDropOverlay zone="center" />
            </div>,
            document.body
          )
        ) : (
          <TabPaneColumnSplitDragOverlay panelRect={target.rect} zone={target.zone} />
        )
      ) : null}
    </DndContext>
  )
}
