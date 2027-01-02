import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { DragPoint } from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import {
  isBackAtDragStart,
  type DragStart
} from '@/components/sidebar/worktree-list/drag/worktree-sidebar-drag-autoscroll'
import { NO_LIFTED_ROWS, type LiftedRows } from '@/lib/list-interaction/lifted-virtual-rows'
import { isOutsideDropWindow } from '@/lib/workspace/ownership/window-drop'
import {
  findBotDropSlot,
  findBotDropTarget,
  keepBotDropTarget,
  type BotDropTarget,
  type BotRowBox
} from './bot-multi-drag-target'
import { planFolderDrop } from '../../folders/bot-folder-drop-plan'
import { resolvePinDrop } from './bot-pins'
import type { FolderDrag } from '../../folders/use-bot-folder-drag'

export type FolderListDrag = FolderDrag & {
  /** The list as shown, folder rows included. */
  rows: readonly { id: string }[]
}

/** What the list draws while several rows are dragged. */
export type BotListDrag = {
  lifted: LiftedRows
  /** The drop moves other rows but not the grabbed one. */
  grabbedStays: boolean
  /** Row index the grabbed row's slot moves in front of, or null to leave it where it is. */
  slot: number | null
  /** The slot is inside a folder. */
  indented: boolean
}

type Hover = { outside: boolean; target: BotDropTarget | null }
const NOWHERE: Hover = { outside: false, target: null }
const OUTSIDE: Hover = { outside: true, target: null }

function readRowBoxes(list: HTMLElement, lifted: LiftedRows): BotRowBox[] {
  const boxes: BotRowBox[] = []
  const rows = list.querySelector<HTMLElement>('[data-bot-rows]')
  for (const row of rows?.querySelectorAll<HTMLElement>(':scope > [data-bot-row]') ?? []) {
    const id = row.dataset.botRow
    if (id && !lifted.has(id) && !row.querySelector('[data-bot-host-header]')) {
      // The gap after Pinned is no part of the row, so nothing drops there.
      const gap = Number.parseFloat(row.style.paddingTop) || 0
      boxes.push({
        id,
        // Unlike a client rect, this ignores the shift that opens the gap.
        top: row.offsetTop + gap,
        height: row.offsetHeight - gap,
        headerHeight: row.querySelector<HTMLElement>('[data-bot-folder-header]')?.offsetHeight
      })
    }
  }
  return boxes
}

/** What a drop at `target` does with the list as it is now, or null when it does nothing. */
function planAt(
  target: BotDropTarget | null,
  folderDrag: FolderListDrag | undefined,
  keys: readonly string[],
  manual: boolean,
  grabbedId: string
) {
  const kept = target && !target.start && folderDrag && keepBotDropTarget(target, folderDrag.rows)
  // The same target object means the pointer is on that row; anything else is a fallback.
  const release = kept && { target: kept, keys, grabbedId, direct: kept === target && !kept.own }
  const allowed = release && resolvePinDrop(release)
  if (!allowed) {
    return null
  }
  const drop = planFolderDrop(folderDrag.layout, allowed.target, allowed.keys, manual)
  return kept.own && drop.place.relativeTo === undefined ? null : { ...drop, ...allowed, release }
}

/** Dragging several bots or group chats: one plan says which rows leave the list and where they land. */
export function useBotMultiDrag(args: {
  listRef: RefObject<HTMLDivElement | null>
  /** The list's height before any row left it. */
  restingHeightRef: RefObject<number>
  startRef: RefObject<DragStart>
  /** The grabbed row, or null while fewer than two rows are dragged. */
  grabbedId: string | null
  keys: readonly string[]
  /** Without folders only the grabbed row reorders, through the single drag. */
  folderDrag: FolderListDrag | undefined
  manual: boolean
}) {
  const { listRef, restingHeightRef, startRef, grabbedId, keys, folderDrag, manual } = args
  const [hover, setHover] = useState<Hover>(NOWHERE)
  const active = grabbedId !== null
  const { outside, target } = active ? hover : NOWHERE
  const plan = useMemo(
    () => (grabbedId === null ? null : planAt(target, folderDrag, keys, manual, grabbedId)),
    [folderDrag, grabbedId, keys, manual, target]
  )

  const inHand = !active
    ? []
    : outside
      ? keys
      : folderDrag
        ? target?.start
          ? []
          : keys.filter((key) => key !== grabbedId && (!plan || plan.moving.has(key)))
        : []
  // Joined, so a new target that moves the same rows leaves the list alone.
  const inHandIds = inHand.join('\n')
  const lifted = useMemo<LiftedRows>(
    () => (inHandIds ? new Map(inHandIds.split('\n').map((key) => [key, 0])) : NO_LIFTED_ROWS),
    [inHandIds]
  )
  const listDrag = useMemo(
    (): BotListDrag | undefined =>
      active
        ? {
            lifted,
            grabbedStays: plan !== null && !plan.moving.has(grabbedId),
            slot:
              plan && folderDrag
                ? findBotDropSlot(folderDrag.rows, plan.place, folderDrag.layout)
                : null,
            indented: Boolean(plan?.place.folder)
          }
        : undefined,
    [active, folderDrag, grabbedId, lifted, plan]
  )

  const latest = useRef({ folderDrag, lifted, outside })
  // The last answer holds while the pointer and the list do, even as rows leave under it.
  const held = useRef<{ x: number; y: number; scrollTop: number; target: Hover['target'] }>(null)
  useLayoutEffect(() => {
    latest.current = { folderDrag, lifted, outside }
  }, [folderDrag, lifted, outside])
  useLayoutEffect(() => {
    for (const place of [startRef.current, held.current]) {
      if (place && listRef.current) {
        place.scrollTop = listRef.current.scrollTop
      }
    }
  }, [lifted, listRef, startRef])

  /** The drop target under the pointer. The drag draws it and the release saves it. */
  function targetAt({ clientX: x, clientY: y }: DragPoint): BotDropTarget | null {
    const beyond = isOutsideDropWindow(x, y)
    if (beyond !== latest.current.outside) {
      held.current = null
      // The rows leave or return before anything is measured against them.
      flushSync(() => setHover(beyond ? OUTSIDE : NOWHERE))
    }
    const list = listRef.current
    const { folderDrag, lifted } = latest.current
    if (beyond || !list || !folderDrag || !grabbedId) {
      return null
    }
    const { scrollTop } = list
    if (isBackAtDragStart(startRef.current, y, list)) {
      return { start: true }
    }
    const last = held.current
    if (last?.x === x && last.y === y && last.scrollTop === scrollTop) {
      return last.target
    }
    const element = document.elementFromPoint(x, y)
    const rows = list.querySelector('[data-bot-rows]')
    let target: BotDropTarget | null = null
    if (element?.closest('[data-sidebar-section-header="bots"],[data-bot-no-folder]')) {
      target = { folder: null }
    } else if (rows && list.contains(element)) {
      const top = y - rows.getBoundingClientRect().top
      target = findBotDropTarget(readRowBoxes(list, lifted), top, grabbedId, folderDrag.layout)
    }
    held.current = { x, y, scrollTop, target }
    return target
  }

  /** Follows the pointer; true when this drag, not the single one, finds the drop. */
  function placeDrag(point: DragPoint): boolean {
    if (!active) {
      return false
    }
    const target = targetAt(point)
    if (!latest.current.outside) {
      setHover((shown) =>
        JSON.stringify(shown.target) === JSON.stringify(target) ? shown : { outside: false, target }
      )
    }
    return folderDrag !== undefined
  }

  /** What a release here drops on, or null when it does nothing. */
  function dropAt(point: DragPoint) {
    const target = targetAt(point)
    return grabbedId && planAt(target, latest.current.folderDrag, keys, manual, grabbedId)
  }

  useLayoutEffect(() => {
    const list = listRef.current
    if (!active || !list) {
      return
    }
    // The sections below stay put while the list is short.
    list.style.minHeight = `${restingHeightRef.current}px`
    return () => {
      list.style.minHeight = ''
      held.current = null
      setHover(NOWHERE)
    }
  }, [active, listRef, restingHeightRef])

  // A drop that keeps no position marks the folder it joins instead of a gap.
  const joins = plan && plan.place.relativeTo === undefined ? plan.place.folder : undefined
  useLayoutEffect(() => {
    if (joins === undefined) {
      return
    }
    const marked = listRef.current?.querySelector<HTMLElement>(
      joins === null ? '[data-bot-no-folder]' : `[data-bot-folder="${CSS.escape(joins)}"]`
    )
    marked?.setAttribute('data-bot-folder-drop', 'inside')
    return () => marked?.removeAttribute('data-bot-folder-drop')
  })

  return { listDrag, outside, placeDrag, dropAt }
}
