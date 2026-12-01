import { useRef, useState, type RefObject } from 'react'
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'

export type SavedAccountReorder<T> = {
  label: (account: T) => string
  move: (ids: string[]) => void
  saving?: boolean
}

export function SortableAccountRows<T extends { id: string }>({
  accounts,
  renderAccount,
  reorder,
  t
}: {
  accounts: readonly T[]
  renderAccount: (account: T, orderHandle?: React.ReactNode) => React.ReactNode
  reorder: SavedAccountReorder<T>
  t: Translate
}): React.JSX.Element {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const dragStarted = useRef(false)
  const ids = accounts.map(({ id }) => id)
  const move = (from: number, to: number): void => {
    if (!reorder.saving && from >= 0 && to >= 0 && from !== to && to < ids.length) {
      reorder.move(arrayMove(ids, from, to))
    }
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={() => {
        dragStarted.current = true
      }}
      onDragEnd={({ active, over }) => {
        if (over) {
          move(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)))
        }
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {accounts.map((account, index) => (
          <SortableAccountRow
            key={account.id}
            id={account.id}
            label={reorder.label(account)}
            saving={reorder.saving ?? false}
            dragStarted={dragStarted}
            moveUp={index > 0 ? () => move(index, index - 1) : undefined}
            moveDown={index < ids.length - 1 ? () => move(index, index + 1) : undefined}
            render={(handle) => renderAccount(account, handle)}
            t={t}
          />
        ))}
      </SortableContext>
    </DndContext>
  )
}

function SortableAccountRow({
  id,
  label,
  saving,
  dragStarted,
  moveUp,
  moveDown,
  render,
  t
}: {
  id: string
  label: string
  saving: boolean
  dragStarted: RefObject<boolean>
  moveUp?: () => void
  moveDown?: () => void
  render: (handle: React.ReactNode) => React.ReactNode
  t: Translate
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } =
    useSortable({ id, disabled: saving })
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? 'relative z-10 opacity-80' : undefined}
    >
      {render(
        <DropdownMenu open={menuOpen} onOpenChange={(open) => setMenuOpen(open && !saving)}>
          <DropdownMenuTrigger asChild>
            <Button
              ref={setActivatorNodeRef}
              type="button"
              variant="ghost-inset"
              size="icon-xs"
              className="relative z-10 shrink-0 touch-none cursor-grab active:cursor-grabbing aria-disabled:cursor-default"
              aria-disabled={saving || undefined}
              aria-label={t('accounts.order.handle', 'Reorder {{account}}', { account: label })}
              onPointerDown={(event) => {
                if (event.isPrimary && event.button === 0) {
                  dragStarted.current = false
                }
                listeners?.onPointerDown?.(event)
                // Radix usually opens on pointer down, which would interrupt the drag.
                event.preventDefault()
              }}
              onClick={(event) => {
                // Escape can cancel the drag before its held pointer is released.
                if (!saving && (!dragStarted.current || event.detail === 0)) {
                  setMenuOpen(true)
                }
              }}
            >
              <GripVertical className="size-3.5" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem disabled={!moveUp || saving} onSelect={moveUp}>
              {t('accounts.order.moveUp', 'Move up')}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!moveDown || saving} onSelect={moveDown}>
              {t('accounts.order.moveDown', 'Move down')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
