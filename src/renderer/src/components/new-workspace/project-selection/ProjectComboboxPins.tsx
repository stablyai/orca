import { Pin, PinOff } from 'lucide-react'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

// A press that stays put still chooses the project.
const DRAG_ACTIVATION = { activationConstraint: { distance: 4 } }

/** The row's shortcut chip, which also pins: a pinned project keeps the shortcut it shows. */
export function ProjectPinChip({
  pinned,
  armed,
  shortcut,
  shortcutSizer,
  onToggle
}: {
  pinned: boolean
  armed: boolean
  shortcut: ReactNode
  /** Any row's shortcut. A row without one takes its width, so the pins share a column. */
  shortcutSizer: ReactNode
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const pinHidden = !pinned && !armed
  return (
    <button
      type="button"
      // The search field keeps focus; its own shortcut toggles the pin.
      tabIndex={-1}
      aria-label={
        pinned
          ? t('startPage.unpinProject', 'Unpin project')
          : t('startPage.pinProject', 'Pin project')
      }
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
      className={cn(
        'group/pin relative inline-flex h-4 shrink-0 items-center gap-1 rounded px-1 text-muted-foreground tabular-nums transition-colors',
        'after:absolute after:-inset-y-1.5 after:inset-x-0 hover:text-foreground',
        // The shortcut drops its own chip for this one.
        '[&>span]:bg-transparent [&>span]:px-0',
        shortcut && 'bg-foreground/5 hover:bg-foreground/10',
        // Hidden, the pin leaves its width outside the chip, so nothing moves when it shows.
        pinHidden && (shortcut ? 'can-hover:ml-4' : 'can-hover:opacity-0')
      )}
    >
      <Pin
        className={cn(
          'size-3',
          pinned && 'fill-current group-hover/pin:hidden',
          pinHidden && shortcut && 'can-hover:hidden'
        )}
      />
      {pinned ? <PinOff className="hidden size-3 group-hover/pin:block" /> : null}
      {shortcut ??
        (shortcutSizer ? (
          <span aria-hidden="true" className="invisible -mx-1">
            {shortcutSizer}
          </span>
        ) : null)}
    </button>
  )
}

export function PinnedProjectRows({
  ids,
  onMove,
  children
}: {
  ids: string[]
  onMove: (id: string, overId: string) => void
  children: ReactNode
}): React.JSX.Element {
  const sensors = useSensors(useSensor(PointerSensor, DRAG_ACTIVATION))
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (over && active.id !== over.id) {
          onMove(String(active.id), String(over.id))
        }
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  )
}

export function SortablePinnedRow({
  id,
  children
}: {
  id: string
  children: ReactNode
}): React.JSX.Element {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id })
  return (
    <div
      ref={setNodeRef}
      role="presentation"
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && 'relative z-10 opacity-80')}
    >
      {children}
    </div>
  )
}
