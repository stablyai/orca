import { ipcMain, webContents } from 'electron'
import {
  BROWSER_HOST_PIXEL_RATIO_CHANNEL,
  BROWSER_SCREENCAST_FIT_SCALE_CHANNEL
} from '../../../../shared/browser/runtime/runtime-browser-screencast-contracts'
import { reportScreencastHostPixelRatio } from './browser-screencast-host-scale'
import { setGuestCdpWheelFitScale } from '../debugger/guest-cdp-input-scale'

let installed = false

export function installScreencastFitScaleReporting(): void {
  if (installed) {
    return
  }
  installed = true
  ipcMain.on(BROWSER_HOST_PIXEL_RATIO_CHANNEL, (event, ratio: unknown) => {
    if (
      !event.sender.isDestroyed() &&
      event.senderFrame === event.sender.mainFrame &&
      typeof ratio === 'number' &&
      Number.isFinite(ratio) &&
      ratio > 0 &&
      ratio <= 20
    ) {
      reportScreencastHostPixelRatio(event.sender, ratio)
    }
  })
  ipcMain.on(BROWSER_SCREENCAST_FIT_SCALE_CHANNEL, (event, value: unknown) => {
    if (
      event.sender.isDestroyed() ||
      event.senderFrame !== event.sender.mainFrame ||
      !value ||
      typeof value !== 'object' ||
      !('guestId' in value) ||
      typeof value.guestId !== 'number' ||
      !Number.isSafeInteger(value.guestId) ||
      value.guestId <= 0 ||
      !('scale' in value) ||
      typeof value.scale !== 'number' ||
      !Number.isFinite(value.scale) ||
      value.scale <= 0 ||
      value.scale > 1
    ) {
      return
    }
    const guest = webContents.fromId(value.guestId)
    if (!guest || guest.isDestroyed() || guest.hostWebContents !== event.sender) {
      return
    }
    setGuestCdpWheelFitScale(guest, value.scale)
  })
}
