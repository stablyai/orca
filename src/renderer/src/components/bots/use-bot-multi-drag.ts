import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import {
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { NO_LIFTED_ROWS, type LiftedRows } from '@/lib/list-interaction/lifted-virtual-rows'
import { classifyWindowDropRelease } from '@/lib/workspace/ownership/window-drop'
import {
  findBotDropSlot,
  findBotDropTarget,
  keepBotDropTarget,
  type BotDropTarget,
  type BotRowBox
} from './bot-multi-drag-target'
import { planFolderDrop } from './bot-folder-drop-plan'
import type { FolderDrag } from './use-bot-folder-drag'

export type FolderListDrag = FolderDrag & {
  /** The list as shown, folder rows included. */
  rows: readonly { id: string }[]
}

/** What the list draws while several rows are dragged. */
export type BotListDrag = {
  lifted: LiftedRows
  /** Row index the grabbed row's slot moves in front of, or null to leave it where it is. */
  slot: number | null
  /** The slot is inside a folder. */
  indented: boolean
}

type Point = Pick<PointerEvent, 'clientX' | 'clientY'>
type Hover = { outside: boolean; target: BotDropTarget | null }
const NOWHERE: Hover = { outside: false, target: null }

function sameTarget(a: BotDropTarget | null, b: BotDropTarget | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.folder === b.folder &&
      a.relativeTo === b.relativeTo &&
      a.after === b.after &&
      a.own === b.own &&
      a.otherwise?.relativeTo === b.otherwise?.relativeTo)
  )
}

function isOutsideWindow({ clientX, clientY }: Point): boolean {
  return (
    Boolean(window.api?.ownership?.dropTarget) &&
    classifyWindowDropRelease({
      clientX,
      clientY,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    }) !== 'local'
  )
}

function readRowBoxes(list: HTMLElement, lifted: LiftedRows): BotRowBox[] {
  const boxes: BotRowBox[] = []
  const rows = list.querySelector<HTMLElement>('[data-bot-rows]')
  for (const row of rows?.querySelectorAll<HTMLElement>(':scope > [data-bot-row]') ?? []) {
    const id = row.dataset.botRow
    if (id && !lifted.has(id)) {
      boxes.push({
        id,
        // Unlike a client rect, this ignores the shift that opens the gap.
        top: row.offsetTop,
        height: row.offsetHeight,
        headerHeight: row.querySelector<HTMLElement>('[data-bot-folder-header]')?.offsetHeight
      })
    }
  }
  return boxes
}

/** Dragging several bots or group chats: one plan says which rows leave the list and where they land. */
export function useBotMultiDrag(args: {
  listRef: RefObject<HTMLDivElement | null>
  sessionRef: RefObject<DragPointerSession | null>
  /** The list's height before any row left it. */
  restingHeightRef: RefObject<number>
  /** The grabbed row, or null while fewer than two rows are dragged. */
  grabbedId: string | null
  keys: readonly string[]
  /** Without folders only the grabbed row reorders, through the single drag. */
  folderDrag: FolderListDrag | undefined
  manual: boolean
}) {
  const { listRef, sessionRef, restingHeightRef, grabbedId, keys, folderDrag, manual } = args
  const [hover, setHover] = useState<Hover>(NOWHERE)
  const active = grabbedId !== null
  const { outside, target } = active ? hover : NOWHERE

  const plan = useMemo(() => {
    const kept = target && folderDrag && keepBotDropTarget(target, folderDrag.rows)
    if (!kept) {
      return null
    }
    const drop = planFolderDrop(folderDrag.layout, kept, keys, manual)
    return kept.own && drop.place.relativeTo === undefined ? null : { ...drop, target: kept }
  }, [folderDrag, keys, manual, target])

  const listDrag = useMemo((): BotListDrag | undefined => {
    if (!active) {
      return undefined
    }
    const inHand = outside
      ? keys
      : folderDrag
        ? keys.filter((key) => key !== grabbedId && (!plan || plan.moving.has(key)))
        : []
    return {
      lifted: inHand.length > 0 ? new Map(inHand.map((key) => [key, 0])) : NO_LIFTED_ROWS,
      slot:
        plan && folderDrag ? findBotDropSlot(folderDrag.rows, plan.place, folderDrag.layout) : null,
      indented: Boolean(plan?.place.folder)
    }
  }, [active, folderDrag, grabbedId, keys, outside, plan])

  const lastPoint = useRef<{ x: number; y: number; scrollTop: number } | null>(null)
  const latest = useRef({ folderDrag, listDrag, plan })
  useLayoutEffect(() => {
    latest.current = { folderDrag, listDrag, plan }
  })

  function targetAt(point: Point): BotDropTarget | null {
    const list = listRef.current
    const { folderDrag, listDrag } = latest.current
    const element = document.elementFromPoint(point.clientX, point.clientY)
    if (!list || !folderDrag || !listDrag || !element || !grabbedId) {
      return null
    }
    if (element.closest('[data-sidebar-section-header="bots"],[data-bot-no-folder]')) {
      return { folder: null }
    }
    const rows = list.querySelector('[data-bot-rows]')
    if (!rows || !list.contains(element)) {
      return null
    }
    const y = point.clientY - rows.getBoundingClientRect().top
    return findBotDropTarget(readRowBoxes(list, listDrag.lifted), y, grabbedId, folderDrag.layout)
  }

  function hoverAt(point: Point): void {
    lastPoint.current = {
      x: point.clientX,
      y: point.clientY,
      scrollTop: listRef.current?.scrollTop ?? 0
    }
    const target = targetAt(point)
    setHover((shown) =>
      !shown.outside && sameTarget(shown.target, target) ? shown : { outside: false, target }
    )
  }
  const hoverAtRef = useRef(hoverAt)
  useLayoutEffect(() => {
    hoverAtRef.current = hoverAt
  })

  useLayoutEffect(() => {
    const list = listRef.current
    if (!active || !list) {
      return
    }
    // The sections below stay put while the list is short.
    list.style.minHeight = `${restingHeightRef.current}px`
    let point: Point | null = null
    let frame: number | undefined
    let wasOutside = false
    const schedule = (): void => {
      if (point && !wasOutside && latest.current.folderDrag && frame === undefined) {
        frame = requestAnimationFrame(() => {
          frame = undefined
          if (point && !wasOutside) {
            hoverAtRef.current(point)
          }
        })
      }
    }
    // Captured, so the rows are back in the list before the single drag measures it.
    const onMove = (event: PointerEvent): void => {
      const session = sessionRef.current
      if (!session || !matchesDragPointerMove(session, event)) {
        return
      }
      point = event
      if (isOutsideWindow(event) !== wasOutside) {
        wasOutside = !wasOutside
        flushSync(() => setHover({ outside: wasOutside, target: null }))
      }
      schedule()
    }
    window.addEventListener('pointermove', onMove, true)
    list.addEventListener('scroll', schedule)
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
      window.removeEventListener('pointermove', onMove, true)
      list.removeEventListener('scroll', schedule)
      list.style.minHeight = ''
      lastPoint.current = null
      setHover(NOWHERE)
    }
  }, [active, listRef, restingHeightRef, sessionRef])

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

  /** What a release here drops on: exactly what is drawn, unless the pointer moved since. */
  function releaseTarget(event: PointerEvent): BotDropTarget | null {
    const { folderDrag, plan } = latest.current
    const last = lastPoint.current
    if (
      last?.x === event.clientX &&
      last.y === event.clientY &&
      last.scrollTop === (listRef.current?.scrollTop ?? 0)
    ) {
      return plan?.target ?? null
    }
    const next = targetAt(event)
    const drop = next && folderDrag && planFolderDrop(folderDrag.layout, next, keys, manual)
    return drop && !(next.own && drop.place.relativeTo === undefined) ? next : null
  }

  return { listDrag, outside, releaseTarget }
}
