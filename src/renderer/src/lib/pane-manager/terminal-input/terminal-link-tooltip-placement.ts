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

      let lift = 0
      const setLift = (next: number): void => {
        // The observer below watches this style, so write only changes.
        if (next === lift) {
          return
        }
        lift = next
        tooltip.style.bottom = next > 0 ? `${next}px` : ''
        tooltip.toggleAttribute('data-above-cursor', next > 0)
      }

      const update = (): void => {
        const buffer = terminal.buffer.active
        const row = buffer.baseY + buffer.cursorY - buffer.viewportY
        if (row < 0 || row >= terminal.rows) {
          setLift(0)
          return
        }
        const screenRect = screen.getBoundingClientRect()
        const rowHeight = screenRect.height / terminal.rows
        const rowBottom = screenRect.top + (row + 1) * rowHeight
        const rowTop = rowBottom - rowHeight
        const paneBottom = pane.getBoundingClientRect().bottom
        const tooltipHeight = tooltip.getBoundingClientRect().height
        const coversCursor =
          rowHeight > 0 &&
          tooltipHeight > 0 &&
          rowTop < paneBottom &&
          rowBottom > paneBottom - tooltipHeight
        const fitsAbove = rowTop - tooltipHeight >= screenRect.top
        setLift(coversCursor && fitsAbove ? Math.ceil(paneBottom - rowTop) : 0)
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
