import type { ILink, IMarker, Terminal } from '@xterm/xterm'

const OPEN_DELAY_MS = 600
// A repaint sends leave, then replays the hover; closing at once would blink.
const CLOSE_GRACE_MS = 100
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt'])

export type PaneLinkTooltipView = { text: string; left: number; top: number; height: number }

type HoveredLink = {
  target: string
  label: string
  range: ILink['range']
  left: number
  row: number
  marker: IMarker | undefined
  openAt: number
}

function sameRange(a: ILink['range'], b: ILink['range']): boolean {
  return (
    a.start.x === b.start.x && a.start.y === b.start.y && a.end.x === b.end.x && a.end.y === b.end.y
  )
}

/** Names the hovered terminal link. Link providers drive it; TerminalLinkTooltip draws it. */
export class PaneLinkTooltip {
  private link: HoveredLink | null = null
  private view: PaneLinkTooltipView | null = null
  private covered = false
  private dismissedAt = -Infinity
  private openTimer: number | undefined
  private closeTimer: number | undefined
  private listening: AbortController | null = null
  private readonly listeners = new Set<() => void>()

  constructor(private readonly terminal: Terminal) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly getView = (): PaneLinkTooltipView | null => (this.covered ? null : this.view)

  show(event: MouseEvent, range: ILink['range'], target: string): void {
    window.clearTimeout(this.closeTimer)
    if (this.link?.target === target && sameRange(this.link.range, range)) {
      this.scheduleOpen(this.link)
      return
    }
    this.close()
    // xterm replays its last mouse event after output; only a new move may reopen a dismissed tooltip.
    if (event.timeStamp <= this.dismissedAt || event.buttons !== 0) {
      return
    }
    const { baseY, cursorY, viewportY } = this.terminal.buffer.active
    const line = range.start.y - 1
    this.link = {
      target,
      label: target,
      range,
      left: event.clientX,
      row: line - viewportY,
      marker: this.terminal.registerMarker(line - baseY - cursorY),
      openAt: performance.now() + OPEN_DELAY_MS
    }
    this.listen()
    this.scheduleOpen(this.link)
  }

  /** Replaces the text of a link that is still hovered, once its display name is known. */
  setLabel(target: string, label: string): void {
    if (this.link?.target !== target) {
      return
    }
    this.link.label = label
    if (this.view) {
      this.setView({ ...this.view, text: label })
    }
  }

  hide(): void {
    window.clearTimeout(this.openTimer)
    window.clearTimeout(this.closeTimer)
    if (this.link) {
      this.closeTimer = window.setTimeout(() => this.close(), CLOSE_GRACE_MS)
    }
  }

  readonly dismiss = (): void => {
    this.dismissedAt = performance.now()
    this.close()
  }

  /** Keeps the tooltip away while a rich preview of the same link is open. */
  cover(): () => void {
    this.covered = true
    this.notify()
    return () => {
      this.covered = false
      this.notify()
    }
  }

  private scheduleOpen(link: HoveredLink): void {
    window.clearTimeout(this.openTimer)
    if (!this.view) {
      this.openTimer = window.setTimeout(() => this.open(), link.openAt - performance.now())
    }
  }

  private open(): void {
    const screen = this.terminal.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
    if (!this.link || !screen?.height) {
      return
    }
    const { range, label, left, row } = this.link
    const first = Math.max(0, row)
    const end = Math.min(this.terminal.rows, row + range.end.y - range.start.y + 1)
    if (end <= first) {
      return
    }
    const rowHeight = screen.height / this.terminal.rows
    this.setView({
      text: label,
      left,
      top: screen.top + first * rowHeight,
      height: (end - first) * rowHeight
    })
  }

  private listen(): void {
    this.listening = new AbortController()
    const { signal } = this.listening
    const capture = { signal, capture: true }
    this.terminal.element?.addEventListener('pointerdown', this.dismiss, capture)
    window.addEventListener('resize', this.dismiss, { signal })
    window.addEventListener(
      'keydown',
      (event) => {
        if (!MODIFIER_KEYS.has(event.key)) {
          this.dismiss()
        }
      },
      capture
    )
    // Output also fires onScroll while the user reads scrollback, where the link stays put.
    const scroll = this.terminal.onScroll(() => {
      const { row, marker } = this.link ?? {}
      if (!marker || marker.line - this.terminal.buffer.active.viewportY !== row) {
        this.dismiss()
      }
    })
    signal.addEventListener('abort', () => scroll.dispose())
  }

  private close(): void {
    window.clearTimeout(this.openTimer)
    window.clearTimeout(this.closeTimer)
    this.listening?.abort()
    this.listening = null
    this.link?.marker?.dispose()
    this.link = null
    this.setView(null)
  }

  private setView(view: PaneLinkTooltipView | null): void {
    if (view !== this.view) {
      this.view = view
      this.notify()
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}
