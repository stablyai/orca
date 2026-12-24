import { useState } from 'react'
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
import { cn } from '@/lib/class-names'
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

const ACCOUNT_ROWS_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } }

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
  const sensors = useSensors(useSensor(PointerSensor, ACCOUNT_ROWS_POINTER_SENSOR_OPTIONS))
  const [ids, setIds] = useState(() => accounts.map(({ id }) => id))
  // dnd-kit rebuilds each row’s sortable metadata when the items array changes identity.
  if (ids.length !== accounts.length || accounts.some(({ id }, index) => id !== ids[index])) {
    setIds(accounts.map(({ id }) => id))
  }
  const move = (from: number, to: number): void => {
    if (!reorder.saving && from >= 0 && to >= 0 && from !== to && to < ids.length) {
      reorder.move(arrayMove(ids, from, to))
    }
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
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

export function SortableAccountRow({
  id,
  label,
  saving,
  moveUp,
  moveDown,
  extraActions,
  render,
  t
}: {
  id: string
  label: string
  saving: boolean
  moveUp?: () => void
  moveDown?: () => void
  extraActions?: React.ReactNode
  render: (handle: React.ReactNode) => React.ReactNode
  t: Translate
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } =
    useSortable({ id, disabled: saving })
  return (
    // The row rule and the in-card scroller's row count land on this wrapper, not the card inside.
    <div
      ref={setNodeRef}
      data-settings-row=""
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('group/account-row', isDragging && 'relative z-10 opacity-80')}
    >
      {render(
        <span
          className={cn(
            'absolute left-0 top-1/2 z-10 flex -translate-y-1/2 text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none',
            // Hidden until its row is hovered or keyboard-focused; touch-only screens keep it visible.
            !isDragging &&
              !menuOpen &&
              'can-hover:pointer-events-none can-hover:opacity-0 can-hover:group-hover/account-row:pointer-events-auto can-hover:group-hover/account-row:opacity-100 can-hover:group-has-[:focus-visible]/account-row:pointer-events-auto can-hover:group-has-[:focus-visible]/account-row:opacity-100'
          )}
        >
          <DropdownMenu open={menuOpen} onOpenChange={(open) => setMenuOpen(open && !saving)}>
            <DropdownMenuTrigger asChild>
              <Button
                ref={setActivatorNodeRef}
                type="button"
                variant="ghost-inset"
                size="icon-xs"
                className="size-6 touch-none cursor-grab active:cursor-grabbing aria-disabled:cursor-default"
                aria-disabled={saving || undefined}
                aria-label={t('accounts.order.handle', 'Reorder {{account}}', { account: label })}
                onPointerDown={(event) => {
                  listeners?.onPointerDown?.(event)
                  // Radix usually opens on pointer down, which would interrupt the drag.
                  event.preventDefault()
                }}
                onClick={() => {
                  if (!saving) {
                    setMenuOpen(true)
                  }
                }}
              >
                <GripVertical className="size-[15px]" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem disabled={!moveUp || saving} onSelect={moveUp}>
                {t('accounts.order.moveUp', 'Move up')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!moveDown || saving} onSelect={moveDown}>
                {t('accounts.order.moveDown', 'Move down')}
              </DropdownMenuItem>
              {extraActions}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      )}
    </div>
  )
}
