import type { IBufferCell, Terminal } from '@xterm/xterm'

function uniformEdgeColor(terminal: Terminal, cell: IBufferCell): number | undefined {
  const buffer = terminal.buffer.active
  if (buffer.type !== 'alternate' || terminal.options.allowTransparency) {
    return
  }

  const { cols, rows } = terminal
  let color: number | undefined
  for (let y = 0; y < rows; y++) {
    const line = buffer.getLine(buffer.viewportY + y)
    const step = y === 0 || y === rows - 1 ? 1 : Math.max(1, cols - 1)
    for (let x = 0; x < cols; x += step) {
      if (!line?.getCell(x, cell) || cell.isInverse() || !cell.isBgRGB()) {
        return
      }
      const background = cell.getBgColor()
      color ??= background
      if (color !== background) {
        return
      }
    }
  }
  return color
}

export function attachTerminalEdgeFill(terminal: Terminal): void {
  const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
  if (!screen) {
    return
  }
  const cell = terminal.buffer.active.getNullCell()
  let painted: number | undefined
  terminal.onRender(() => {
    const color = uniformEdgeColor(terminal, cell)
    if (color === painted) {
      return
    }
    painted = color
    const cssColor = color === undefined ? '' : `#${color.toString(16).padStart(6, '0')}`
    screen.classList.toggle('orca-edge-fill', color !== undefined)
    screen.style.setProperty('--orca-terminal-edge-color', cssColor)
  })
}
