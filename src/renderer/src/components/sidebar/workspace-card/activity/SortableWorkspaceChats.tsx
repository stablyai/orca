import { useMemo, useState, type ReactNode } from 'react'
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { sortableDragAnnouncements } from '@/lib/sortable-drag-announcements'
import { useAppStateView } from '@/store/retained-views/app-state-view'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { moveWorkspaceChat } from './workspace-chat-order'
import { useWorktreeAgentRow } from './useWorktreeAgentRows'

function chatName(row?: DashboardAgentRow): string {
  return row?.tab.customTitle || row?.entry.prompt || row?.tab.title || ''
}

export function SortableWorkspaceChats({
  ids,
  orderKey,
  children
}: {
  ids: readonly string[]
  orderKey: string
  children: (id: string) => ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const store = useAppStateView()
  const [announcement, setAnnouncement] = useState('')
  const accessibility = useMemo(
    () => ({
      announcements: sortableDragAnnouncements(
        (id) => chatName(store.getState().agentStatusByPaneKey.projection.row(String(id))),
        t
      ),
      screenReaderInstructions: {
        draggable: t(
          'components.native-chat.queuedMessages.reorderHint',
          'Drag to reorder, or use the Up and Down arrow keys.'
        )
      }
    }),
    [store, t]
  )
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  return (
    <DndContext
      accessibility={accessibility}
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (over) {
          moveWorkspaceChat(orderKey, ids, String(active.id), String(over.id))
        }
      }}
    >
      <SortableContext items={[...ids]} strategy={verticalListSortingStrategy}>
        {ids.map((id, index) => (
          <SortableChat
            key={id}
            id={id}
            onMove={(offset) => {
              const target = ids[index + offset]
              if (target) {
                const position = moveWorkspaceChat(orderKey, ids, id, target)
                if (position !== undefined) {
                  setAnnouncement(
                    t(
                      'sidebar.chatOrder.moved',
                      'Moved {{chat}} to position {{position}} of {{count}}.',
                      {
                        chat: chatName(store.getState().agentStatusByPaneKey.projection.row(id)),
                        position,
                        count: ids.length
                      }
                    )
                  )
                }
              }
            }}
          >
            {children(id)}
          </SortableChat>
        ))}
      </SortableContext>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </DndContext>
  )
}

function SortableChat({
  id,
  children,
  onMove
}: {
  id: string
  children: ReactNode
  onMove: (offset: number) => void
}): React.JSX.Element {
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id })
  const row = useWorktreeAgentRow(id)
  const t = useTranslate()
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'group/chat-order flex min-w-0 items-start',
        isDragging && 'relative z-10 bg-sidebar'
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      <span className="shrink-0 opacity-0 group-hover/chat-order:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        <Button
          type="button"
          variant="ghost-muted-inset"
          size="icon-xs"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          // The enclosing workspace card has its own native drag gesture.
          onMouseDown={(event) => event.preventDefault()}
          className="size-5 touch-none cursor-grab active:cursor-grabbing"
          aria-keyshortcuts="ArrowUp ArrowDown"
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              event.stopPropagation()
              onMove(event.key === 'ArrowUp' ? -1 : 1)
            }
          }}
          aria-label={t('sidebar.chatOrder.reorder', 'Reorder {{chat}}', {
            chat: chatName(row)
          })}
        >
          <GripVertical className="size-3.5" />
        </Button>
      </span>
    </div>
  )
}
