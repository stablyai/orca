import { Component, createRef, type ReactNode } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import type { SidebarThread } from '../thread-record'
import type { ThreadListRow } from './unified-thread-rows'

type Props = {
  scroller: HTMLElement | null
  rows: readonly ThreadListRow[]
  active: readonly SidebarThread[]
  archived: readonly SidebarThread[]
  children: ReactNode
}
type Drawn = { top: number; opacity: string; leaving?: { copy: HTMLElement; box: DOMRect } }
type Before = ReadonlyMap<string, Drawn>

const TIMING = { duration: 150, easing: 'ease-out' } as const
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
  row.kind === 'thread' && row.archived ? `${row.key}:done` : row.key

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
function copyRow(row: HTMLElement): HTMLElement {
  const copy = row.cloneNode(true)
  if (!(copy instanceof HTMLElement)) {
    return row
  }
  const originals = [row, ...row.querySelectorAll('*')]
  for (const [index, element] of [copy, ...copy.querySelectorAll('*')].entries()) {
    if (element instanceof HTMLElement) {
      const style = getComputedStyle(originals[index])
      for (const name of COPIED_STYLES) {
        element.style.setProperty(name, style.getPropertyValue(name))
      }
      LIVE_ATTRIBUTES.forEach((name) => element.removeAttribute(name))
    }
  }
  return copy
}

function movedBetweenSections(before: Props, after: Props): boolean {
  if (before.archived === after.archived) {
    return false
  }
  const joins = (from: readonly SidebarThread[], to: readonly SidebarThread[]): boolean => {
    const keys = new Set(from.map((thread) => thread.paneKey))
    return to.some((thread) => keys.has(thread.paneKey))
  }
  return joins(before.active, after.archived) || joins(before.archived, after.active)
}

/** Fades a thread out when it is marked done, or not done, while the rows around it slide into place. */
export class ThreadListMotion extends Component<Props, Record<string, never>, Before | null> {
  private readonly copies = createRef<HTMLDivElement>()
  private running: Animation[] = []

  getSnapshotBeforeUpdate(previous: Props): Before | null {
    const { scroller, rows } = this.props
    if (
      !scroller ||
      previous.scroller !== scroller ||
      previous.rows === rows ||
      document.hidden ||
      // Closing the thread's pane can change the rows again before they come to rest.
      (this.running.length === 0 && !movedBetweenSections(previous, this.props)) ||
      readPrefersReducedMotion()
    ) {
      return null
    }
    const view = scroller.getBoundingClientRect()
    if (view.height === 0 || view.width === 0) {
      return null
    }
    const kept = new Set(rows.map(motionKey))
    return new Map(
      drawnRows(scroller, previous.rows).map(([key, node]) => {
        const box = node.getBoundingClientRect()
        const leaves = !kept.has(key) && box.bottom > view.top && box.top < view.bottom
        return [
          key,
          {
            top: box.top,
            opacity: this.running.length ? getComputedStyle(node).opacity : '1',
            leaving: leaves ? { copy: copyRow(node), box } : undefined
          }
        ]
      })
    )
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
    this.stop()
    const placed = drawnRows(scroller, rows).map(
      ([key, node]) => [key, node, node.getBoundingClientRect().top] as const
    )
    const origin = copies.getBoundingClientRect()

    // A row that comes or goes travels with the row above it.
    const shifts = new Map<string, number>()
    let shift = 0
    for (const [key, node, top] of placed) {
      const from = before.get(key)
      shift = from ? from.top - top : shift
      shifts.set(key, shift)
      if (Math.abs(shift) >= 0.5 || from?.opacity !== '1') {
        this.running.push(
          node.animate(
            [
              { opacity: from?.opacity ?? 0, transform: `translateY(${shift}px)` },
              { opacity: 1, transform: 'none' }
            ],
            TIMING
          )
        )
      }
    }

    let travel = 0
    for (const [key, { leaving }] of before) {
      travel = shifts.has(key) ? -(shifts.get(key) ?? 0) : travel
      if (leaving) {
        const { copy, box } = leaving
        Object.assign(copy.style, {
          position: 'absolute',
          zIndex: '0',
          top: `${box.top - origin.top}px`,
          left: `${box.left - origin.left}px`,
          width: `${box.width}px`,
          height: `${box.height}px`
        })
        copies.append(copy)
        copy.animate([{ opacity: 0, transform: `translateY(${travel}px)` }], TIMING).onfinish =
          () => copy.remove()
      }
    }

    if (this.running.length > 0) {
      // The next row must not light up, or take a click, while it passes under the pointer.
      scroller.dataset.moving = ''
      const { running } = this
      void Promise.all(running.map((animation) => animation.finished)).then(
        () => this.running === running && this.stop(),
        () => undefined
      )
    }
  }

  componentWillUnmount(): void {
    this.stop()
  }

  private stop(): void {
    const { running } = this
    this.running = []
    running.forEach((animation) => animation.cancel())
    delete this.props.scroller?.dataset.moving
  }

  render(): ReactNode {
    return (
      <>
        {/* Not padding: a pinned heading would stop below it. */}
        <div ref={this.copies} inert className="relative h-px" />
        {this.props.children}
      </>
    )
  }
}
