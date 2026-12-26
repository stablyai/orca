import { randomUUID } from 'node:crypto'
import { ipcMain, webContents } from 'electron'
import {
  BROWSER_SCREENCAST_VIEWPORT_CHANNEL,
  BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL
} from '../../../../../shared/browser/runtime/runtime-browser-screencast-contracts'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserViewportEmulation } from './browser-viewport-emulation'
import type { BrowserViewportRecords } from './browser-viewport-records'

// Renderer answers on the next animation frame (~16ms); cap waits for throttled or hidden windows.
const SCREENCAST_HOST_VIEWPORT_READY_TIMEOUT_MS = 250

export class BrowserScreencastPaneViewport {
  constructor(
    private readonly guests: Pick<BrowserGuestLookup, 'rendererForPage'>,
    private readonly records: Pick<
      BrowserViewportRecords,
      'viewerSession' | 'beginViewerSession' | 'restoreViewerViewportOnRelease'
    >,
    private readonly emulation: Pick<BrowserViewportEmulation, 'enqueue' | 'apply'>
  ) {}

  /** Sizes a webview's hosting box to an active screencast viewport so wider clients aren't cropped; null restores desktop sizing. */
  async setScreencastViewportInPane(
    browserPageId: string,
    guestWebContentsId: number,
    size: { width: number; height: number } | null,
    options?: { deadlineAt?: number; restorePreset?: boolean }
  ): Promise<boolean> {
    const renderer = this.guests.rendererForPage(browserPageId)
    const guest = webContents.fromId(guestWebContentsId)
    if (size === null) {
      const gen = guest && this.records.viewerSession(guest)
      let delivered = false
      if (renderer && !renderer.isDestroyed()) {
        try {
          renderer.send(BROWSER_SCREENCAST_VIEWPORT_CHANNEL, { browserPageId, size: null })
          delivered = true
        } catch {
          // Disposed frames throw; desktop restore continues.
        }
      }
      if (guest) {
        const restored = await this.records.restoreViewerViewportOnRelease(
          browserPageId,
          guest,
          gen,
          options?.restorePreset,
          (task) => this.emulation.enqueue(browserPageId, task),
          (requested, applyOptions) =>
            this.emulation.apply(browserPageId, requested, guestWebContentsId, applyOptions)
        )
        return restored && delivered
      }
      return delivered
    }
    if (!guest) {
      return false
    }
    this.records.beginViewerSession(guest)
    if (!renderer || renderer.isDestroyed()) {
      return false
    }
    const deadlineAt = options?.deadlineAt
    const remainingMs =
      deadlineAt === undefined ? SCREENCAST_HOST_VIEWPORT_READY_TIMEOUT_MS : deadlineAt - Date.now()
    const waitMs = Math.min(SCREENCAST_HOST_VIEWPORT_READY_TIMEOUT_MS, remainingMs)
    if (waitMs <= 0) {
      try {
        renderer.send(BROWSER_SCREENCAST_VIEWPORT_CHANNEL, { browserPageId, size })
        return true
      } catch {
        return false
      }
    }
    const token = randomUUID()
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (delivered: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        ipcMain.removeListener(BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL, onReady)
        if (!renderer.isDestroyed()) {
          renderer.removeListener('destroyed', onDestroyed)
        }
        resolve(delivered)
      }
      const onDestroyed = (): void => finish(false)
      const onReady = (event: Electron.IpcMainEvent, reply: unknown): void => {
        if (
          event.sender.id === renderer.id &&
          reply !== null &&
          typeof reply === 'object' &&
          'token' in reply &&
          reply.token === token
        ) {
          finish(true)
        }
      }
      const timer = setTimeout(() => finish(true), waitMs)
      ipcMain.on(BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL, onReady)
      renderer.once('destroyed', onDestroyed)
      try {
        renderer.send(BROWSER_SCREENCAST_VIEWPORT_CHANNEL, { browserPageId, size, token })
      } catch {
        finish(false)
      }
    })
  }
}
