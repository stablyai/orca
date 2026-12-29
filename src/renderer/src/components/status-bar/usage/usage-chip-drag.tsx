import React, { useRef } from 'react'
import { DndContext, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { TabDragPointerSensor } from '@/components/tab-group/drag/tab-drag-pointer-sensor'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { moveUsageProvider } from '../../../../../shared/agent-usage/display/usage-order'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

type Provider = ProviderRateLimits['provider']

const SENSOR_OPTIONS = { activationConstraint: { distance: 5 } }
// The drag is pointer-only, and the default announcements are untranslated.
const SILENT = {
  onDragStart: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined
}

/** The usage menu opens on press, so a press on a chip waits for release to tell a click from a drag. */
export function useUsageChipPress(open: boolean, setOpen?: (open: boolean) => void) {
  const opensOnClick = useRef(false)
  return {
    trigger: {
      onPointerDown: (event: React.PointerEvent) => {
        opensOnClick.current =
          !open &&
          event.button === 0 &&
          !event.ctrlKey &&
          event.target instanceof Element &&
          event.target.closest('[data-usage-chip-drag]') !== null
        if (opensOnClick.current) {
          event.preventDefault()
        }
      },
      onClick: () => {
        if (opensOnClick.current) {
          opensOnClick.current = false
          setOpen?.(true)
        }
      }
    },
    onDragStart: () => {
      // Why: a focused chat box takes Escape and stops its agent; blurring a frame can cancel the drag.
      const focused = document.activeElement
      if (focused instanceof HTMLElement && focused.tagName !== 'IFRAME') {
        focused.blur()
      }
      opensOnClick.current = false
      setOpen?.(false)
    }
  }
}

/** The bar's chips, draggable sideways; a drop saves a fixed order. */
export function SortableUsageChips({
  listed,
  shown,
  onDragStart,
  children
}: {
  /** Every provider in the bar's order, folded ones included. */
  listed: readonly ProviderRateLimits[]
  shown: readonly ProviderRateLimits[]
  onDragStart: () => void
  children: (p: ProviderRateLimits) => React.ReactNode
}): React.JSX.Element {
  const order = useAppStoreKey('usageOrder')
  // Why this sensor: PointerSensor can take one stray move for a drag and eat the click (#49455).
  const sensors = useSensors(useSensor(TabDragPointerSensor, SENSOR_OPTIONS))
  const ids = shown.map((p) => p.provider)
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[({ transform }) => ({ ...transform, y: 0 })]}
      // Why the body: the chips sit inside a button, which must not hold dnd-kit's live region.
      accessibility={{ announcements: SILENT, container: document.body }}
      onDragStart={onDragStart}
      onDragEnd={({ active, over }) => {
        const [from, to] = [active.id as Provider, over?.id as Provider]
        // Why both: new readings can fold or drop the dragged chip before it lands.
        if (from !== to && ids.includes(from) && ids.includes(to)) {
          const all = listed.map((p) => p.provider)
          appStoreActions.setUsageOrder(moveUsageProvider(order, all, ids, from, to))
        }
      }}
    >
      <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
        {shown.map((p) => (
          <SortableUsageChip key={p.provider} id={p.provider}>
            {children(p)}
          </SortableUsageChip>
        ))}
      </SortableContext>
    </DndContext>
  )
}

function SortableUsageChip({
  id,
  children
}: {
  id: Provider
  children: React.ReactNode
}): React.JSX.Element {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id })
  return (
    <span
      ref={setNodeRef}
      data-usage-chip-drag={id}
      // Why not with Ctrl: on macOS that press is a right-click.
      onPointerDown={(event) => !event.ctrlKey && listeners?.onPointerDown?.(event)}
      className={cn(
        'inline-flex items-center',
        isDragging && 'relative z-10 cursor-grabbing rounded bg-accent ring-4 ring-accent'
      )}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {children}
    </span>
  )
}
