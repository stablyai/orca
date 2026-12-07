import type { Terminal } from '@xterm/xterm'
import {
  findTerminalHttpLinkHit,
  rangeContainsBufferPosition,
  type TerminalHttpLinkHit,
  type TerminalLinkBufferPosition
} from '../../../../../../shared/terminal/links/terminal-link-buffer-hit-testing'
import { terminalOscLinkIdAt } from '../../../../../../shared/terminal/links/terminal-osc-link-cells'
import { getTerminalLinkifierActiveLink } from '@/lib/pane-manager/terminal-input/terminal-linkifier-hover-reset'
import type { LinkDiscoveryTrigger } from '@/components/link-actions/link-discovery-interaction'
import { getTerminalBufferPositionForMouseEvent } from '../../input/pointer/terminal-mouse-buffer-position'
import type { TerminalLinkClickBehavior } from '../gestures/terminal-link-click-behavior'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation
} from '../gestures/terminal-link-activation'

export function isTerminalDiscoveryGesture(
  event: MouseEvent,
  plain: TerminalLinkClickBehavior | undefined
): boolean {
  return (
    event.isTrusted &&
    (plain === 'none'
      ? !event.shiftKey &&
        !(event.ctrlKey && event.metaKey) &&
        isTerminalLinkDirectActivation(event)
      : isTerminalLinkActionActivation(event))
  )
}

type DiscoveryHit = TerminalHttpLinkHit & { oscId?: number; position: TerminalLinkBufferPosition }

export function canonicalTerminalHttpLink(text: string): string | null {
  const parsed = URL.parse(text)
  return parsed?.host && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    ? parsed.href
    : null
}

export function terminalLinkDiscoveryGesture(terminal: Terminal) {
  const element = terminal.element
  const hitAt = (event: MouseEvent): DiscoveryHit | null => {
    const position = getTerminalBufferPositionForMouseEvent(terminal, event)
    if (!position) {
      return null
    }
    const buffer = terminal.buffer.active
    const oscId = terminalOscLinkIdAt(buffer.getLine(position.y - 1), position.x - 1)
    if (oscId) {
      // Xterm's synchronous OSC provider is primed on press, even without prior hover.
      const link = getTerminalLinkifierActiveLink(terminal)
      const url = link && canonicalTerminalHttpLink(link.text)
      return link && url && rangeContainsBufferPosition(link.range, position, terminal.cols)
        ? { url, range: link.range, oscId, position }
        : null
    }
    const printed = findTerminalHttpLinkHit(buffer, position, terminal.cols)
    return printed && { ...printed, position }
  }
  function triggerFor(element: HTMLElement, hit: DiscoveryHit): LinkDiscoveryTrigger {
    const buffer = terminal.buffer.active
    const viewport = buffer.viewportY
    const { range } = hit
    const rows = Array.from({ length: range.end.y - range.start.y + 1 }, (_, i) =>
      buffer.getLine(range.start.y + i - 1)?.translateToString()
    )
    return {
      element,
      anchorRect: () => {
        const screen = element.querySelector('.xterm-screen')?.getBoundingClientRect()
        if (!screen || terminal.cols <= 0 || terminal.rows <= 0) {
          return element.getBoundingClientRect()
        }
        const width = screen.width / terminal.cols
        const height = screen.height / terminal.rows
        const leftCell = hit.position.y === range.start.y ? range.start.x - 1 : 0
        const rightCell = hit.position.y === range.end.y ? range.end.x : terminal.cols
        const topRow = Math.max(0, range.start.y - viewport - 1)
        const bottomRow = Math.min(terminal.rows, range.end.y - viewport)
        return new DOMRect(
          screen.left + leftCell * width,
          screen.top + topRow * height,
          (rightCell - leftCell) * width,
          (bottomRow - topRow) * height
        )
      },
      isLive: () =>
        element.isConnected &&
        terminal.buffer.active === buffer &&
        buffer.viewportY === viewport &&
        terminalOscLinkIdAt(buffer.getLine(hit.position.y - 1), hit.position.x - 1) === hit.oscId &&
        rows.every(
          (text, i) => buffer.getLine(range.start.y + i - 1)?.translateToString() === text
        ),
      matches: (event) => {
        if (!event.composedPath().includes(element)) {
          return false
        }
        const position = getTerminalBufferPositionForMouseEvent(terminal, event)
        return Boolean(position && rangeContainsBufferPosition(range, position, terminal.cols))
      },
      subscribe: (dismiss, check) => {
        const scroll = terminal.onScroll(() => dismiss())
        const render = terminal.onRender(check)
        const bufferChange = terminal.buffer.onBufferChange(check)
        return () => {
          scroll.dispose()
          render.dispose()
          bufferChange.dispose()
        }
      }
    }
  }
  let pending: { event: MouseEvent; hit: DiscoveryHit; trigger: LinkDiscoveryTrigger } | null = null
  return {
    arm: (event: MouseEvent, allowed: boolean, eligible: (url: string) => boolean): boolean => {
      pending = null
      const hit = allowed && element && hitAt(event)
      if (!element || !hit || !eligible(hit.url)) {
        return false
      }
      pending = { event, hit, trigger: triggerFor(element, hit) }
      return true
    },
    take: (event: MouseEvent, url: string): LinkDiscoveryTrigger | null => {
      const start = pending
      // A provider can report only a physical row. The logical fallback gets this same release.
      if (!start || start.hit.url !== canonicalTerminalHttpLink(url)) {
        return null
      }
      pending = null
      if (
        start.event.button !== event.button ||
        start.event.metaKey !== event.metaKey ||
        start.event.ctrlKey !== event.ctrlKey ||
        !start.trigger.matches(event) ||
        !start.trigger.isLive()
      ) {
        return null
      }
      const released = hitAt(event)
      const range = start.hit.range
      return released &&
        released.url === start.hit.url &&
        released.oscId === start.hit.oscId &&
        released.range.start.x === range.start.x &&
        released.range.start.y === range.start.y &&
        released.range.end.x === range.end.x &&
        released.range.end.y === range.end.y
        ? start.trigger
        : null
    }
  }
}
