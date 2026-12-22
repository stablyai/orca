// Transcript scrolling for a TSP cover: follow the bottom while the user is there, and run the program's reveal/scroll ops.
import type { TspViewCommand } from '../../../../../shared/tsp/tsp-document-contract'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'

/** Within this many px of the end still counts as "at the bottom" (sub-pixel layout, late image loads). */
export const TSP_FOLLOW_BOTTOM_SLACK_PX = 24
const LINE_SCROLL_PX = 40
const PAGE_SCROLL_RATIO = 0.9

type ScrollMetrics = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>

export function isTspScrolledToBottom(el: ScrollMetrics): boolean {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= TSP_FOLLOW_BOTTOM_SLACK_PX
}

/** Tracks whether new content should pull the transcript to the bottom. */
export class TspFollowBottom {
  private following = true
  private programmaticTop: number | null = null

  isFollowing(): boolean {
    return this.following
  }

  /** User or layout scroll: follow again only once the user is back at the bottom. */
  onScroll(el: ScrollMetrics): void {
    if (this.programmaticTop !== null && Math.abs(el.scrollTop - this.programmaticTop) <= 1) {
      this.programmaticTop = null
      return
    }
    this.programmaticTop = null
    this.following = isTspScrolledToBottom(el)
  }

  /** Content grew or the pane resized: keep the end in view while following. */
  onContentResize(el: ScrollMetrics): void {
    if (!this.following) {
      return
    }
    const bottom = Math.max(0, el.scrollHeight - el.clientHeight)
    if (el.scrollTop !== bottom) {
      this.programmaticTop = bottom
      el.scrollTop = bottom
    }
  }

  /** A scroll the program asked for decides following from where it lands. */
  noteCommandScroll(): void {
    this.programmaticTop = null
  }
}

function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

export function findTspNodeElement(scope: ParentNode, id: string): HTMLElement | null {
  return scope.querySelector<HTMLElement>(`[data-tsp-id="${cssEscape(id)}"]`)
}

function isScrollable(el: HTMLElement): boolean {
  const view = el.ownerDocument.defaultView
  const overflowY = view ? view.getComputedStyle(el).overflowY : ''
  return (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight
}

function nearestScrollContainer(el: HTMLElement, fallback: HTMLElement): HTMLElement {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (isScrollable(node)) {
      return node
    }
    if (node === fallback) {
      break
    }
  }
  return fallback
}

/** Runs one reveal/scroll op; ids without DOM (regions, unmarked nodes) scroll the main column. */
export function runTspViewCommand(
  command: TspViewCommand,
  scope: ParentNode,
  mainScroller: HTMLElement
): void {
  const target = findTspNodeElement(scope, command.id)
  const behavior = motionSafeScrollBehavior()
  if (command.type === 'reveal') {
    if (target) {
      target.scrollIntoView({ block: command.where, behavior })
      return
    }
    mainScroller.scrollTo({
      top: command.where === 'start' ? 0 : mainScroller.scrollHeight,
      behavior
    })
    return
  }
  const scroller = target ? nearestScrollContainer(target, mainScroller) : mainScroller
  switch (command.by) {
    case 'line-up':
    case 'line-down':
      scroller.scrollBy({
        top: command.by === 'line-up' ? -LINE_SCROLL_PX : LINE_SCROLL_PX,
        behavior
      })
      return
    case 'page-up':
    case 'page-down': {
      const page = Math.max(LINE_SCROLL_PX, scroller.clientHeight * PAGE_SCROLL_RATIO)
      scroller.scrollBy({ top: command.by === 'page-up' ? -page : page, behavior })
      return
    }
    case 'start':
      scroller.scrollTo({ top: 0, behavior })
      return
    case 'end':
      scroller.scrollTo({ top: scroller.scrollHeight, behavior })
  }
}
