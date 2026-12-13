import type { IBufferRange, Terminal } from '@xterm/xterm'
import { parseHttpUrl } from '../../../../../shared/shell/opening/external-browser-types'
import { getTerminalBufferPositionForMouseEvent } from '../input/pointer/terminal-mouse-buffer-position'

type HoveredOscLink = { url: string; range: IBufferRange; rowsText: string }

// xterm hands an OSC 8 link's URI only to its link handler, so right-clicks read the hovered one.
const hoveredOscLinks = new WeakMap<Terminal, HoveredOscLink>()

// IBufferRange rows are 1-based.
function readRangeRows(terminal: Terminal, range: IBufferRange): string {
  const rows: string[] = []
  for (let y = range.start.y; y <= range.end.y; y++) {
    rows.push(terminal.buffer.active.getLine(y - 1)?.translateToString(true) ?? '')
  }
  return rows.join('\n')
}

export function setHoveredTerminalOscLink(
  terminal: Terminal,
  link: { uri: string; range: IBufferRange } | null
): void {
  // Only web links reach the menu, so other schemes are not tracked.
  const url = link ? parseHttpUrl(link.uri) : null
  if (link && url) {
    hoveredOscLinks.set(terminal, {
      url,
      range: link.range,
      rowsText: readRangeRows(terminal, link.range)
    })
  } else {
    hoveredOscLinks.delete(terminal)
  }
}

/** The hovered http(s) OSC 8 link, only when the event's cell is inside it and its rows are unchanged. */
export function readHoveredTerminalOscHttpLink(
  terminal: Terminal,
  event: MouseEvent
): string | null {
  const link = hoveredOscLinks.get(terminal)
  const position = link ? getTerminalBufferPositionForMouseEvent(terminal, event) : null
  if (!link || !position) {
    return null
  }
  const { start, end } = link.range
  const afterStart = position.y > start.y || (position.y === start.y && position.x >= start.x)
  const beforeEnd = position.y < end.y || (position.y === end.y && position.x <= end.x)
  // Output that replaced the link's cells since hover would leave a stale URI.
  if (!afterStart || !beforeEnd || readRangeRows(terminal, link.range) !== link.rowsText) {
    return null
  }
  return link.url
}
