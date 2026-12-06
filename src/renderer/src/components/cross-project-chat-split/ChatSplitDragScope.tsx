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
import { useAppStore } from '@/store'
import TabGroupDropOverlay from '../tab-group/drag/TabGroupDropOverlay'
import TabPaneColumnSplitDragOverlay from '../tab-group/drag/TabPaneColumnSplitDragOverlay'
import { resolveDropZone } from '../tab-group/drag/tab-drop-zone'
import type { TabDropZone } from '../tab-group/drag/tab-drag-data'
import {
  chatSplitReferenceSchema,
  resolveChatSplitTab,
  type ChatSplitReference
} from './chat-split-reference'
import { useChatSplitStore } from './chat-split-state'
import { focusChatSplitPane } from './chat-split-activation'

type DropTarget = { id: string; zone: TabDropZone; rect: DOMRect; reference: ChatSplitReference }

function resolveTarget(event: DragMoveEvent): DropTarget | null {
  const reference = chatSplitReferenceSchema.safeParse(event.active.data.current?.reference)
  const pointer = event.activatorEvent
  if (!reference.success || !event.over || !('clientX' in pointer) || !('clientY' in pointer)) {
    return null
  }
  if (!resolveChatSplitTab(useAppStore.getState(), reference.data)) {
    return null
  }
  const split = useChatSplitStore.getState().snapshot
  const pane = split.panes.find((pane) => pane.id === event.over?.id)
  if (!pane) {
    return null
  }
  const rect = new DOMRect(
    event.over.rect.left,
    event.over.rect.top,
    event.over.rect.width,
    event.over.rect.height
  )
  const zone = pane.reference
    ? resolveDropZone(rect, {
        x: Number(pointer.clientX) + event.delta.x,
        y: Number(pointer.clientY) + event.delta.y
      })
    : 'center'
  const duplicate = split.panes.some(
    (other) =>
      other.reference?.worktreeId === reference.data.worktreeId &&
      other.reference.executionHostId === reference.data.executionHostId &&
      (zone !== 'center' || other.id !== pane.id)
  )
  if (duplicate || (zone !== 'center' && split.panes.length >= 4)) {
    return null
  }
  return { id: pane.id, zone, rect, reference: reference.data }
}

export function ChatSplitDragScope({ children }: { children: ReactNode }): React.JSX.Element {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const [target, setTarget] = useState<DropTarget | null>(null)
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
        const store = useChatSplitStore.getState()
        if (drop.zone === 'center') {
          store.setPane(drop.id, drop.reference)
          focusChatSplitPane(drop.id)
        } else {
          const id = store.addPane(drop.id, drop.zone, drop.reference)
          if (id) {
            focusChatSplitPane(id)
          }
        }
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
