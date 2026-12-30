import { Component, createRef, type ReactNode } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { launchPaneKey, type SidebarThread } from '../thread-record'
import { plainTerminalKey } from './plain-terminal-threads'
import type { ThreadListRow } from './unified-thread-rows'

type Props = {
  scroller: HTMLElement | null
  rows: readonly ThreadListRow[]
  active: readonly SidebarThread[]
  snoozed: readonly SidebarThread[]
  archived: readonly SidebarThread[]
  groupBy: UnifiedSidebarView['threadGroupBy']
  /** The thread in front, which the list shows even where it would leave it out. */
  frontKey: string | undefined
  children: ReactNode
}
type Drawn = {
  box: DOMRect
  opacity: string
  /** False where the row fades out, whether it left or shows up elsewhere. */
  stays: boolean
  copy?: HTMLElement
}
type Before = {
  drawn: ReadonlyMap<string, Drawn>
  /** The first row in view, if the browser may scroll to hold it in place. */
  anchor?: string
}

const TIMING = { duration: 150, easing: 'ease-out' } as const
// More at once is a load or a filter, not a change to follow.
const MAX_CHANGED_THREADS = 8
// A row that passes this many others would cross the list; it fades instead.
const LONG_MOVE_ROWS = 3
// How far rows slide down as they enter with no row above to follow.
const ENTER_TRAVEL_PX = 40
const COPIED_STYLES = ['opacity', 'color', 'background-color']
// What finds the live rows must not find a copy of one.
const LIVE_ATTRIBUTES = [
  'id',
  'data-testid',
  'data-thread-list-row',
  'data-thread-target',
  'data-review-worktree'
]

// A thread changes sections by fading out of one and into the other, not by crossing the list.
const motionKey = (row: ThreadListRow): string =>
  row.kind !== 'thread'
    ? row.key
    : row.archived
      ? `${row.key}:done`
      : row.snoozed
        ? `${row.key}:snoozed`
        : row.key

function drawnRows(
  scroller: HTMLElement,
  rows: readonly ThreadListRow[]
): (readonly [string, HTMLElement])[] {
  const keys = new Map(rows.map((row) => [row.key, motionKey(row)]))
  return [...scroller.querySelectorAll<HTMLElement>('[data-thread-list-row]')].flatMap((node) => {
    const key = keys.get(node.dataset.threadListRow ?? '')
    return key === undefined ? [] : [[key, node] as const]
  })
}

/** A still of the row, keeping the hover look it had under the pointer. */
function copyRow(row: HTMLElement, fading: boolean): HTMLElement {
  const copy = row.cloneNode(true)
  if (!(copy instanceof HTMLElement)) {
    return row
  }
  const copies = [copy, ...copy.querySelectorAll('*')]
  // Only hover and a fade cut short need their computed styles, and reading them all is slow.
  if (row.matches(':hover, :focus-within') || fading) {
    const originals = [row, ...row.querySelectorAll('*')]
    for (const [index, element] of copies.entries()) {
      if (element instanceof HTMLElement) {
        const style = getComputedStyle(originals[index])
        for (const name of COPIED_STYLES) {
          element.style.setProperty(name, style.getPropertyValue(name))
        }
      }
    }
  }
  for (const element of copies) {
    LIVE_ATTRIBUTES.forEach((name) => element.removeAttribute(name))
  }
  return copy
}

function sharesThread(from: readonly SidebarThread[], to: readonly SidebarThread[]): boolean {
  if (!from.length || !to.length) {
    return false
  }
  const keys = new Set(from.map((thread) => thread.paneKey))
  return to.some((thread) => keys.has(thread.paneKey))
}

function movedBetweenSections(before: Props, after: Props): boolean {
  const archivedChanged = before.archived !== after.archived
  const snoozedChanged = before.snoozed !== after.snoozed
  if (!archivedChanged && !snoozedChanged) {
    return false
  }
  return (
    (snoozedChanged &&
      (sharesThread(before.snoozed, after.active) || sharesThread(after.snoozed, before.active))) ||
    (archivedChanged &&
      (sharesThread(before.active, after.archived) ||
        sharesThread(after.active, before.archived))) ||
    (archivedChanged &&
      snoozedChanged &&
      (sharesThread(before.snoozed, after.archived) ||
        sharesThread(after.snoozed, before.archived)))
  )
}

const namesTab = ({ paneKey, tab }: SidebarThread): boolean =>
  paneKey === launchPaneKey(tab.id) || paneKey === plainTerminalKey(tab.id)

/** A terminal's row changes keys once its agent reports, but is still the same row. */
const sameRow = (before: ThreadListRow, after: ThreadListRow): boolean =>
  motionKey(before) === motionKey(after) ||
  (before.kind === 'thread' &&
    after.kind === 'thread' &&
    before.archived === after.archived &&
    before.snoozed === after.snoozed &&
    before.thread.tab.id === after.thread.tab.id &&
    (namesTab(before.thread) || namesTab(after.thread)))

const sameOrder = (before: readonly ThreadListRow[], after: readonly ThreadListRow[]): boolean =>
  before.length === after.length && before.every((row, index) => sameRow(row, after[index]))

/** The user opened or closed a part of the list, or grouped it another way. */
function changedView(before: Props, after: Props): boolean {
  if (before.groupBy !== after.groupBy) {
    return true
  }
  const openParts = (rows: readonly ThreadListRow[]): (readonly [string, boolean])[] =>
    rows.flatMap((row) =>
      row.kind === 'header'
        ? [[row.key, !row.folded] as const]
        : row.kind === 'more'
          ? [[row.key, row.open] as const]
          : []
    )
  const old = new Map(openParts(before.rows))
  return openParts(after.rows).some(([key, open]) => (old.get(key) ?? open) !== open)
}

/** A thread came, went or changed places. Going to another workspace can also add or drop a row, and must stay free. */
function movedThreads(before: Props, after: Props): boolean {
  const threadKeys = (rows: readonly ThreadListRow[]): string[] =>
    rows.flatMap((row) => (row.kind === 'thread' ? [motionKey(row)] : []))
  const old = threadKeys(before.rows)
  const now = threadKeys(after.rows)
  const wasShown = new Set(old)
  const isShown = new Set(now)
  const kept = now.filter((key) => wasShown.has(key))
  // With no row in common, only a thread the list already knew tells a change from a load or a filter.
  if (
    kept.length === 0 &&
    !sharesThread(before.active, after.active) &&
    !sharesThread(before.archived, after.archived)
  ) {
    return false
  }
  const stayed = old.filter((key) => isShown.has(key))
  if (kept.some((key, index) => key !== stayed[index])) {
    return true
  }
  // While the same thread is in front, one that shows up or hides did so by itself, as from a folded group.
  const sameFront = before.frontKey === after.frontKey
  const existed = new Set(sameFront ? [] : before.active.map((thread) => thread.paneKey))
  const exists = new Set(sameFront ? [] : after.active.map((thread) => thread.paneKey))
  const changed =
    now.filter((key) => !wasShown.has(key) && !existed.has(key)).length +
    old.filter((key) => !isShown.has(key) && !exists.has(key)).length
  return changed > 0 && changed <= MAX_CHANGED_THREADS
}

/** The rows in both lists, without those that went a long way. */
function stayingRows(
  before: readonly ThreadListRow[],
  after: readonly ThreadListRow[]
): ReadonlySet<string> {
  const now = new Set(after.map(motionKey))
  const places = new Map(
    before
      .map(motionKey)
      .filter((key) => now.has(key))
      .map((key, index) => [key, index])
  )
  return new Set(
    after
      .map(motionKey)
      .filter((key) => places.has(key))
      .filter((key, index) => Math.abs(index - (places.get(key) ?? index)) < LONG_MOVE_ROWS)
  )
}

/** Slides rows into place as threads come, go and change places, and fades those that enter or leave. */
export class ThreadListMotion extends Component<Props, Record<string, never>, Before | null> {
  private readonly copies = createRef<HTMLDivElement>()
  private running: Animation[] = []
  private fading = new Set<HTMLElement>()
  private readonly shield = createRef<HTMLDivElement>()
  private pending: (() => void) | null = null

  getSnapshotBeforeUpdate(previous: Props): Before | null {
    const { scroller, rows } = this.props
    // Most updates change what a row says. They must end here, before anything reads the layout.
    if (
      !scroller ||
      previous.scroller !== scroller ||
      previous.rows === rows ||
      document.hidden ||
      sameOrder(previous.rows, rows)
    ) {
      return null
    }
    const changedSections = movedBetweenSections(previous, this.props)
    if (
      (!changedSections &&
        (changedView(previous, this.props) || !movedThreads(previous, this.props))) ||
      readPrefersReducedMotion()
    ) {
      return null
    }
    this.start()
    const view = scroller.getBoundingClientRect()
    if (view.height === 0 || view.width === 0) {
      return null
    }
    const staying = stayingRows(previous.rows, rows)
    const headings = new Set(
      previous.rows.flatMap((row) => (row.kind === 'header' ? [row.key] : []))
    )
    const mayAnchor = !changedSections && scroller.scrollTop > 0
    let anchor: string | undefined
    const drawn = new Map<string, Drawn>()
    for (const [key, node] of drawnRows(scroller, previous.rows)) {
      const box = node.getBoundingClientRect()
      const stays = staying.has(key)
      const inView = box.bottom > view.top && box.top < view.bottom
      // A pinned heading holds still while the rows under it move.
      if (mayAnchor && anchor === undefined && stays && inView && !headings.has(key)) {
        anchor = key
      }
      drawn.set(key, {
        box,
        stays,
        opacity: this.fading.has(node) ? getComputedStyle(node).opacity : '1',
        copy: !stays && inView ? copyRow(node, this.fading.has(node)) : undefined
      })
    }
    return { drawn, anchor }
  }

  componentDidUpdate(
    _previous: Props,
    _state: Record<string, never>,
    before: Before | null = null
  ): void {
    const { scroller, rows } = this.props
    const copies = this.copies.current
    if (!before || !scroller || !copies) {
      return
    }
    const { drawn, anchor } = before
    this.stop()
    const view = scroller.getBoundingClientRect()
    const placed = drawnRows(scroller, rows).map(
      ([key, node]) => [key, node, node.getBoundingClientRect()] as const
    )
    if (anchor !== undefined) {
      const now = placed.find(([key]) => key === anchor)?.[2]
      // The browser is about to scroll this away; a slide would move what it holds still.
      if (!now || Math.abs(now.top - (drawn.get(anchor)?.box.top ?? now.top)) >= 0.5) {
        return
      }
    }
    const origin = copies.getBoundingClientRect()
    const start = (): void => this.animate(drawn, placed, view, origin)
    this.pending = start
    // Other effects of this update still read the layout, so change nothing until they have. This is before the paint.
    queueMicrotask(() => this.pending === start && this.start())
  }

  private start(): void {
    const { pending } = this
    this.pending = null
    pending?.()
  }

  private animate(
    drawn: Before['drawn'],
    placed: readonly (readonly [string, HTMLElement, DOMRect])[],
    view: DOMRect,
    origin: DOMRect
  ): void {
    // A row that comes or goes travels with the row above it.
    const shifts = new Map<string, number>()
    let shift = -ENTER_TRAVEL_PX
    for (const [key, node, box] of placed) {
      const old = drawn.get(key)
      const from = old?.stays ? old : undefined
      if (from) {
        shift = from.box.top - box.top
        shifts.set(key, shift)
      }
      const passesView =
        box.bottom + Math.max(shift, 0) > view.top && box.top + Math.min(shift, 0) < view.bottom
      const fades = from?.opacity !== '1'
      if (passesView && (fades || Math.abs(shift) >= 0.5)) {
        const start = { transform: `translateY(${shift}px)` }
        if (fades) {
          this.fading.add(node)
        }
        this.running.push(
          node.animate(
            fades
              ? [
                  { ...start, opacity: from?.opacity ?? 0 },
                  { transform: 'none', opacity: 1 }
                ]
              : [start, { transform: 'none' }],
            TIMING
          )
        )
      }
    }

    let travel = 0
    for (const [key, { copy, box }] of drawn) {
      travel = shifts.has(key) ? -(shifts.get(key) ?? 0) : travel
      if (copy) {
        Object.assign(copy.style, {
          position: 'absolute',
          zIndex: '0',
          top: `${box.top - origin.top}px`,
          left: `${box.left - origin.left}px`,
          width: `${box.width}px`,
          height: `${box.height}px`
        })
        this.copies.current?.append(copy)
        copy.animate([{ opacity: 0, transform: `translateY(${travel}px)` }], TIMING).onfinish =
          () => copy.remove()
      }
    }

    const shield = this.shield.current
    if (this.running.length > 0 && shield) {
      // The next row must not light up, or take a click, while it passes under the pointer.
      Object.assign(shield.style, {
        display: 'block',
        top: `${view.top - origin.top}px`,
        height: `${view.height - 2}px`
      })
      const { running } = this
      void Promise.all(running.map((animation) => animation.finished)).then(
        () => this.running === running && this.stop(),
        () => undefined
      )
    }
  }

  componentWillUnmount(): void {
    this.pending = null
    this.stop()
  }

  private stop(): void {
    const { running } = this
    this.running = []
    this.fading.clear()
    running.forEach((animation) => animation.cancel())
    if (this.shield.current) {
      this.shield.current.style.display = 'none'
    }
  }

  render(): ReactNode {
    return (
      <>
        {/* Not padding: a pinned heading would stop below it. */}
        <div className="relative h-px">
          <div ref={this.copies} inert />
          <div
            ref={this.shield}
            aria-hidden
            data-thread-list-shield=""
            className="absolute inset-x-0 z-20 hidden"
          />
        </div>
        {this.props.children}
      </>
    )
  }
}
