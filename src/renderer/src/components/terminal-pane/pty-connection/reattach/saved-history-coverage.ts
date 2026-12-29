import type { IBuffer } from '@xterm/xterm'

type Scrollback = {
  baseY: number
  getLine: (
    row: number
  ) => Pick<NonNullable<ReturnType<IBuffer['getLine']>>, 'isWrapped'> | undefined
}

/** Whether saved history has at least the lines above the pane's screen: it keeps fewer rows than a pane may. */
export function savedHistoryCoversScrollback(normal: Scrollback, savedHistory: string): boolean {
  // Wrapped rows are one saved line, so both counts hold at any width.
  let missing = 0
  for (let row = 0; row < normal.baseY; row += 1) {
    if (!normal.getLine(row)?.isWrapped) {
      missing += 1
    }
  }
  for (let at = savedHistory.indexOf('\n'); at !== -1 && missing > 0;) {
    missing -= 1
    at = savedHistory.indexOf('\n', at + 1)
  }
  return missing === 0
}
