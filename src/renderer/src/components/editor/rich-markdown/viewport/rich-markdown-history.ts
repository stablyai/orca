import type { HistorySwipeDirection } from '../../../../../../shared/history-swipe/history-swipe-gesture'

const listeners = new Set<() => void>()
let hovered: RichMarkdownHistory | null = null

export function subscribeRichMarkdownHistory(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publish(history: RichMarkdownHistory | null): void {
  hovered = history
  for (const listener of listeners) {
    listener()
  }
}

export function hoveredRichMarkdownHistory(): RichMarkdownHistory | null {
  return hovered
}

export class RichMarkdownHistory {
  private back: number[] = []
  private forward: number[] = []

  constructor(
    private root: HTMLElement,
    private container: HTMLElement,
    private restore: (top: number) => void
  ) {
    root.addEventListener('mouseenter', this.enter)
    root.addEventListener('mouseleave', this.leave)
    if (root.matches(':hover')) {
      this.enter()
    }
  }

  private enter = (): void => {
    publish(this)
  }

  private leave = (): void => {
    if (hovered === this) {
      publish(null)
    }
  }

  dispose(): void {
    this.root.removeEventListener('mouseenter', this.enter)
    this.root.removeEventListener('mouseleave', this.leave)
    this.leave()
  }

  recordJump(): void {
    const top = this.container.scrollTop
    if (this.back.at(-1) !== top) {
      this.back.push(top)
    }
    if (this.back.length > 100) {
      this.back.shift()
    }
    this.forward.length = 0
    if (hovered === this) {
      publish(this)
    }
  }

  canNavigate(direction: HistorySwipeDirection): boolean {
    return this[direction].length > 0
  }

  navigate(direction: HistorySwipeDirection): boolean {
    const top = this[direction].pop()
    if (top === undefined) {
      return false
    }
    const opposite = direction === 'back' ? this.forward : this.back
    opposite.push(this.container.scrollTop)
    this.restore(top)
    publish(this)
    return true
  }
}
