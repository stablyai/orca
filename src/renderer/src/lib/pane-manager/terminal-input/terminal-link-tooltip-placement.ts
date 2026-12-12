import type { IDisposable, ITerminalAddon } from '@xterm/xterm'

export function terminalLinkTooltipPlacement(tooltip: HTMLElement): ITerminalAddon {
  let visibility: MutationObserver | undefined
  let render: IDisposable | undefined
  return {
    activate(terminal) {
      const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
      const pane = tooltip.parentElement
      if (!screen || !pane) {
        return
      }

      const update = (): void => {
        const buffer = terminal.buffer.active
        const row = buffer.baseY + buffer.cursorY - buffer.viewportY
        if (row < 0 || row >= terminal.rows) {
          tooltip.removeAttribute('data-above-cursor')
          return
        }
        const screenRect = screen.getBoundingClientRect()
        const rowHeight = screenRect.height / terminal.rows
        const rowBottom = screenRect.top + (row + 1) * rowHeight
        const paneBottom = pane.getBoundingClientRect().bottom
        const tooltipHeight = tooltip.getBoundingClientRect().height
        tooltip.toggleAttribute(
          'data-above-cursor',
          rowHeight > 0 &&
            tooltipHeight > 0 &&
            rowBottom - rowHeight < paneBottom &&
            rowBottom > paneBottom - tooltipHeight
        )
      }
      // Every link provider shows the pane tooltip through its inline display property.
      visibility = new MutationObserver(() => {
        if (tooltip.style.display === 'none') {
          render?.dispose()
          render = undefined
        } else {
          render ??= terminal.onRender(update)
          update()
        }
      })
      visibility.observe(tooltip, { attributes: true, attributeFilter: ['style'] })
    },
    dispose() {
      visibility?.disconnect()
      render?.dispose()
    }
  }
}
