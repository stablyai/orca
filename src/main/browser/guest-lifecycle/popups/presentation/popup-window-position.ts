import { BrowserWindow } from 'electron'
import type { WindowBoundsRect } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { resolveDisplayWorkAreaForBounds } from '../../../../window/ownership/secondary-window-initial-bounds'

type PopupOpenerPlacement = { openerBounds: WindowBoundsRect; workArea: WindowBoundsRect }

export function resolvePopupOpenerPlacement(
  opener: Electron.WebContents | undefined
): PopupOpenerPlacement | undefined {
  if (!opener || opener.isDestroyed()) {
    return undefined
  }
  const openerBounds = BrowserWindow.fromWebContents(opener.hostWebContents ?? opener)?.getBounds()
  const workArea = openerBounds && resolveDisplayWorkAreaForBounds(openerBounds)
  return workArea ? { openerBounds, workArea } : undefined
}

/** Centers a popup on its opener's window, kept inside the display that window is on. */
export function centerPopupOverOpener(
  { openerBounds, workArea }: PopupOpenerPlacement,
  size: { width: number; height: number }
): { x: number; y: number } {
  const centeredX = openerBounds.x + (openerBounds.width - size.width) / 2
  const centeredY = openerBounds.y + (openerBounds.height - size.height) / 2
  const maxX = workArea.x + workArea.width - size.width
  const maxY = workArea.y + workArea.height - size.height
  return {
    x: Math.round(Math.max(workArea.x, Math.min(centeredX, maxX))),
    y: Math.round(Math.max(workArea.y, Math.min(centeredY, maxY)))
  }
}
