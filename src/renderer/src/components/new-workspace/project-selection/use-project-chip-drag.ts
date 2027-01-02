import { useState, type RefObject } from 'react'
import { PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { placeProjectPin } from '@/lib/workspace/creation/pinned-projects'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PROJECT_ROW_ITEM } from './project-row-animation'

// A press that stays put still chooses the project.
const DRAG_ACTIVATION = { activationConstraint: { distance: 4 } }
/** Dragged this far above or below the row, a chip is no longer among the pins. */
const ROW_REACH_PX = 34

type ChipBox = { id: string; left: number; width: number }
type Delta = { x: number; y: number }

type ChipDrag = {
  id: string
  wasPinned: boolean
  /** Where the chip goes if it is dropped unpinned; null when it then no longer fits the row. */
  unpinnedIndex: number | null
  boxes: readonly ChipBox[]
  gap: number
  delta: Delta
  inPins: boolean
}

export type ChipDragPreview = {
  id: string
  inPins: boolean
  wasPinned: boolean
  leavesRow: boolean
  pinIndex: number
  otherPins: readonly string[]
  offsets: Readonly<Record<string, number>>
  /** The span the pins cover, and the place the chip would take. */
  pinZone: { left: number; width: number } | null
  slot: { left: number; width: number } | null
}

function readBoxes(chips: HTMLElement | null, shownIds: readonly string[]): ChipBox[] {
  return Array.from(
    chips?.querySelectorAll<HTMLElement>(`:scope > [${PROJECT_ROW_ITEM}]`) ?? [],
    (chip) => ({
      id: chip.getAttribute(PROJECT_ROW_ITEM) ?? '',
      left: chip.offsetLeft,
      width: chip.offsetWidth
    })
  ).filter(({ id }) => shownIds.includes(id))
}

function previewDrag(drag: ChipDrag, delta: Delta, pinnedIds: readonly string[]): ChipDragPreview {
  const { boxes, gap } = drag
  const box = boxes.find(({ id }) => id === drag.id) ?? boxes[0]
  const others = boxes.filter(({ id }) => id !== drag.id)
  const pins = others.filter(({ id }) => pinnedIds.includes(id))
  const rest = others.filter(({ id }) => !pinnedIds.includes(id))
  const start = boxes[0].left
  const left = box.left + delta.x
  let pinsEnd = start
  let pinIndex = 0
  for (const pin of pins) {
    if (pinsEnd + pin.width / 2 < left) {
      pinIndex += 1
    }
    pinsEnd += pin.width + gap
  }
  // Leaving takes more travel than entering. The chip beside the pins starts at the edge, so it enters latest.
  const beside = !drag.wasPinned && rest.every((other) => other.left > box.left)
  const reach = drag.inPins ? 1 : beside ? 0.2 : 0.6
  const inPins =
    Math.abs(delta.y) < ROW_REACH_PX && left + box.width / 2 < pinsEnd + box.width * reach
  const leavesRow = !inPins && drag.unpinnedIndex === null
  const order = inPins
    ? [...pins.toSpliced(pinIndex, 0, box), ...rest]
    : [
        ...pins,
        ...(drag.unpinnedIndex === null ? rest : rest.toSpliced(drag.unpinnedIndex, 0, box))
      ]
  const offsets: Record<string, number> = {}
  let slot: ChipDragPreview['slot'] = null
  let x = start
  for (const item of order) {
    if (item === box) {
      slot = { left: x, width: box.width }
    } else {
      offsets[item.id] = x - item.left
    }
    x += item.width + gap
  }
  const pinsWidth = pinsEnd - start + (inPins ? box.width + gap : 0) - gap
  return {
    id: drag.id,
    inPins,
    wasPinned: drag.wasPinned,
    leavesRow,
    pinIndex,
    otherPins: pins.map(({ id }) => id),
    offsets,
    pinZone: pinsWidth > 0 ? { left: start, width: pinsWidth } : null,
    slot
  }
}

/** Dragging a chip among the pins places its pin; dropping it anywhere else removes the pin. */
export function useProjectChipDrag({
  shownIds,
  chipsRef,
  gap,
  unpinnedIndex,
  onBeforeDrop
}: {
  shownIds: readonly string[]
  chipsRef: RefObject<HTMLElement | null>
  gap: number
  unpinnedIndex: (id: string) => number | null
  onBeforeDrop: (id: string) => void
}) {
  const pinnedIds = useAppStoreKey('pinnedProjectIds')
  const sensors = useSensors(useSensor(PointerSensor, DRAG_ACTIVATION))
  const [started, setDrag] = useState<ChipDrag | null>(null)
  // A row that changes under the drag makes its measurements stale.
  const drag =
    started?.boxes.length === shownIds.length &&
    started.boxes.every(({ id }, index) => id === shownIds[index])
      ? started
      : null

  const finish = (event: DragEndEvent, drop: boolean): void => {
    onBeforeDrop(String(event.active.id))
    setDrag(null)
    if (!drag || !drop) {
      return
    }
    const { inPins, wasPinned, otherPins, pinIndex } = previewDrag(drag, event.delta, pinnedIds)
    if (inPins) {
      appStoreActions.setPinnedProjectIds(placeProjectPin(pinnedIds, otherPins, drag.id, pinIndex))
    } else if (wasPinned) {
      appStoreActions.setPinnedProjectIds(pinnedIds.filter((id) => id !== drag.id))
    }
  }

  return {
    preview: drag && previewDrag(drag, drag.delta, pinnedIds),
    context: {
      sensors,
      autoScroll: false,
      onDragStart: ({ active }: { active: { id: string | number } }) => {
        const id = String(active.id)
        const wasPinned = pinnedIds.includes(id)
        setDrag({
          id,
          wasPinned,
          unpinnedIndex: unpinnedIndex(id),
          boxes: readBoxes(chipsRef.current, shownIds),
          gap,
          delta: { x: 0, y: 0 },
          inPins: wasPinned
        })
      },
      onDragMove: ({ delta }: { delta: Delta }) =>
        setDrag(
          (current) =>
            current && {
              ...current,
              delta,
              inPins: previewDrag(current, delta, pinnedIds).inPins
            }
        ),
      onDragEnd: (event: DragEndEvent) => finish(event, true),
      onDragCancel: (event: DragEndEvent) => finish(event, false)
    }
  }
}
