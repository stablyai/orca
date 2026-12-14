import type { IBufferRange, Terminal } from '@xterm/xterm'
import { parseHttpUrl } from '../../../../../shared/shell/opening/external-browser-types'
import { getTerminalBufferPositionForMouseEvent } from '../input/pointer/terminal-mouse-buffer-position'

type HoveredOscLink = { url: string; range: IBufferRange; cellsText: string }

// xterm hands an OSC 8 link's URI only to its link handler, so right-clicks read the hovered one.
const hoveredOscLinks = new WeakMap<Terminal, HoveredOscLink>()

// Only the link's own cells; IBufferRange is 1-based with an inclusive end.
function readRangeCells(terminal: Terminal, range: IBufferRange): string {
  const rows: string[] = []
  for (let y = range.start.y; y <= range.end.y; y++) {
    const startColumn = y === range.start.y ? range.start.x - 1 : 0
    const endColumn = y === range.end.y ? range.end.x : undefined
    const line = terminal.buffer.active.getLine(y - 1)
    rows.push(line?.translateToString(false, startColumn, endColumn) ?? '')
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
      cellsText: readRangeCells(terminal, link.range)
    })
  } else {
    hoveredOscLinks.delete(terminal)
  }
}

/** The hovered http(s) OSC 8 link, only when the event's cell is inside it and its cells are unchanged. */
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
  if (!afterStart || !beforeEnd || readRangeCells(terminal, link.range) !== link.cellsText) {
    return null
  }
  return link.url
}
