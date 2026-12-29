import type { Terminal } from '@xterm/xterm'

/** Gives a DOM-less terminal an 8x16 px cell; at 80x24, 14t answers 4;384;640t and 16t answers 6;16;8t. */
export function stub8x16PixelCell(terminal: Pick<Terminal, 'cols' | 'rows'>): void {
  const screenElement = {
    getBoundingClientRect: () => ({ width: terminal.cols * 8, height: terminal.rows * 16 })
  }
  Object.defineProperty(terminal, 'element', { value: { querySelector: () => screenElement } })
}
