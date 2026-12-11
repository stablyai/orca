import { randomUUID } from 'node:crypto'
import { changeOffscreenPageViewport } from '../../../backends/offscreen-page-viewport-capture-gate'
import { ipcMain, webContents } from 'electron'
import {
  BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID,
  buildBrowserAnnotationViewportBridgeScript
} from '../../../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import type { BrowserAnnotationViewportBridgeOptions } from '../../../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import type { BrowserViewportOverride } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { BROWSER_AGENT_VIEWPORT_CHANNEL } from '../../../../../shared/browser/automation/browser-agent-activity-contract'
import {
  BROWSER_SCREENCAST_VIEWPORT_CHANNEL,
  BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL
} from '../../../../../shared/browser/runtime/runtime-browser-screencast-contracts'
import {
  bumpGuestDeviceMetricsEpoch,
  sendGuestCdpCommand
} from '../../../cdp/debugger/guest-cdp-command'
import { touchEmulationParams } from '../../../cdp/input/guest-touch-emulation'
import { BrowserManagerDevTools } from '../devtools/browser-manager-devtools'

// Renderer answers on the next animation frame (~16ms); cap waits for throttled or hidden windows.
const SCREENCAST_HOST_VIEWPORT_READY_TIMEOUT_MS = 250

export abstract class BrowserManagerViewport extends BrowserManagerDevTools {
  private readonly screencastHostViewportGenByTabId = new Map<string, number>()

  /** Sizes the pane's page box to an agent's viewport as a preset does: wider pages scroll, not crop. */
  showAgentViewportInPane(guestWebContentsId: number, override: BrowserViewportOverride): void {
    const browserPageId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    const renderer = browserPageId ? this.resolveRendererForBrowserTab(browserPageId) : null
    if (!browserPageId || !renderer || renderer.isDestroyed()) {
      return
    }
    // Requested, so the wheel pans the box as for a preset; the pane's next reset clears it.
    const previous = this.viewportPresetByTabId.get(browserPageId)
    this.viewportPresetByTabId.set(browserPageId, {
      guestWebContentsId,
      requested: override,
      applied: previous?.guestWebContentsId === guestWebContentsId ? previous.applied : null
    })
    try {
      renderer.send(BROWSER_AGENT_VIEWPORT_CHANNEL, {
        browserPageId,
        width: override.width,
        height: override.height
      })
    } catch {
      // A sizing hint must not fail the command; disposed frames throw.
    }
  }

  /** Sizes a webview's hosting box to an active screencast viewport so wider clients aren't cropped; null restores desktop sizing. */
  async setScreencastViewportInPane(
    browserPageId: string,
    guestWebContentsId: number,
    size: { width: number; height: number } | null,
    options?: { deadlineAt?: number; restorePreset?: boolean }
  ): Promise<boolean> {
    const renderer = this.resolveRendererForBrowserTab(browserPageId)
    if (size === null) {
      const restoreGen = this.screencastHostViewportGenByTabId.get(browserPageId) ?? 0
      if (renderer && !renderer.isDestroyed()) {
        try {
          renderer.send(BROWSER_SCREENCAST_VIEWPORT_CHANNEL, { browserPageId, size: null })
        } catch {
          // Disposed frames throw; desktop restore continues.
        }
      }
      if (options?.restorePreset) {
        await this.enqueueViewportOp(browserPageId, () => {
          // Check ownership at execution time so a replacement stream cannot be clobbered by a queued restore.
          if ((this.screencastHostViewportGenByTabId.get(browserPageId) ?? 0) !== restoreGen) {
            return Promise.resolve(false)
          }
          this.screencastHostViewportGenByTabId.delete(browserPageId)
          const preset = this.viewportPresetByTabId.get(browserPageId)
          if (preset?.guestWebContentsId !== guestWebContentsId || preset.requested === null) {
            return Promise.resolve(false)
          }
          this.viewportScrollStateByTabId.delete(browserPageId)
          return this.doSetViewportOverrideImpl(browserPageId, preset.requested, guestWebContentsId)
        }).catch(() => false)
      } else {
        this.screencastHostViewportGenByTabId.delete(browserPageId)
      }
      return true
    }
    this.screencastHostViewportGenByTabId.set(
      browserPageId,
      (this.screencastHostViewportGenByTabId.get(browserPageId) ?? 0) + 1
    )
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

  // Never detach here: other CDP clients, including the agent bridge, would lose their state.
  async setViewportOverride(
    browserTabId: string,
    override: BrowserViewportOverride | null
  ): Promise<boolean> {
    const expectedWebContentsId = this.webContentsIdByTabId.get(browserTabId)
    if (expectedWebContentsId !== undefined) {
      // Record intent now for panning; update applied metrics only after CDP accepts them.
      const previous = this.viewportPresetByTabId.get(browserTabId)
      this.viewportPresetByTabId.set(browserTabId, {
        guestWebContentsId: expectedWebContentsId,
        requested: override,
        applied: previous?.guestWebContentsId === expectedWebContentsId ? previous.applied : null
      })
    }
    // Host resize precedes CDP completion; discard stale wheel bounds until the renderer updates them.
    this.viewportScrollStateByTabId.delete(browserTabId)
    return this.enqueueViewportOp(browserTabId, () =>
      this.doSetViewportOverrideImpl(browserTabId, override, expectedWebContentsId)
    )
  }

  private async enqueueViewportOp(
    browserTabId: string,
    task: () => Promise<boolean>
  ): Promise<boolean> {
    const prev = this.viewportOpsByTabId.get(browserTabId) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(task)
    this.viewportOpsByTabId.set(browserTabId, next)
    try {
      return await next
    } finally {
      // A later request may own the tail; deleting it would break serialization.
      if (this.viewportOpsByTabId.get(browserTabId) === next) {
        this.viewportOpsByTabId.delete(browserTabId)
      }
    }
  }

  async setAnnotationViewportBridge(
    browserTabId: string,
    options: BrowserAnnotationViewportBridgeOptions,
    resolveGuest: () => Electron.WebContents | null
  ): Promise<boolean> {
    const prev = this.annotationViewportBridgeOpsByTabId.get(browserTabId) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(() => {
        // Document invalidation retires queued geometry.
        if (this.annotationViewportBridgeOpsByTabId.get(browserTabId) !== next) {
          return false
        }
        return this.doSetAnnotationViewportBridgeImpl(options, resolveGuest)
      })
    this.annotationViewportBridgeOpsByTabId.set(browserTabId, next)
    try {
      return await next
    } finally {
      if (this.annotationViewportBridgeOpsByTabId.get(browserTabId) === next) {
        this.annotationViewportBridgeOpsByTabId.delete(browserTabId)
      }
    }
  }

  // Resolve after queueing: document and browsing guests may have changed while this op waited.
  protected async doSetAnnotationViewportBridgeImpl(
    options: BrowserAnnotationViewportBridgeOptions,
    resolveGuest: () => Electron.WebContents | null
  ): Promise<boolean> {
    // The resolver owns stale cleanup; a healthy guest with mismatched ownership must stay alive.
    const guest = resolveGuest()
    if (!guest || guest.isDestroyed()) {
      return false
    }

    try {
      // Isolate the bridge token from page scripts.
      await guest.executeJavaScriptInIsolatedWorld(
        BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID,
        [{ code: buildBrowserAnnotationViewportBridgeScript(options) }],
        false
      )
      return true
    } catch {
      return false
    }
  }

  protected async doSetViewportOverrideImpl(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    expectedWebContentsId: number | undefined
  ): Promise<boolean> {
    const webContentsId = this.webContentsIdByTabId.get(browserTabId)
    if (!webContentsId || webContentsId !== expectedWebContentsId) {
      return false
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      this.unregisterGuest(browserTabId)
      return false
    }

    try {
      if (!guest.debugger.isAttached()) {
        if (override === null) {
          this.recordAppliedViewportOverride(browserTabId, webContentsId, null)
          if (!this.hasTabIdentityOverrideWork(guest, this.resolveTabNavigationUrl(guest))) {
            return true
          }
        }
        guest.debugger.attach('1.3')
        this.invalidateGuestMemoryProtection(guest)
      }
    } catch (err) {
      console.warn('[browser-manager] setViewportOverride: failed to attach debugger', {
        browserTabId,
        webContentsId,
        error: err instanceof Error ? err.message : String(err)
      })
      return false
    }

    const dbg = guest.debugger
    const metricsApplied = await this.runViewportEmulationStep(browserTabId, 'device metrics', () =>
      override
        ? sendGuestCdpCommand(guest, 'Emulation.setDeviceMetricsOverride', {
            width: override.width,
            height: override.height,
            deviceScaleFactor: override.deviceScaleFactor,
            mobile: override.mobile
          })
        : (() => {
            bumpGuestDeviceMetricsEpoch(guest)
            return changeOffscreenPageViewport(guest, () =>
              dbg.sendCommand('Emulation.clearDeviceMetricsOverride', {})
            )
          })()
    )
    // Record before awaiting again so a later detach cannot be overwritten by stale applied metrics.
    if (metricsApplied) {
      this.recordAppliedViewportOverride(browserTabId, webContentsId, override)
    }
    const touchApplied = await this.runViewportEmulationStep(browserTabId, 'touch emulation', () =>
      dbg.sendCommand(
        'Emulation.setTouchEmulationEnabled',
        touchEmulationParams(override?.mobile === true)
      )
    )
    if (this.webContentsIdByTabId.get(browserTabId) !== webContentsId) {
      return false
    }
    // Match identity to accepted device metrics even when the requested preset fails.
    const identityApplied = await this.runViewportEmulationStep(browserTabId, 'identity', () =>
      this.retargetTabIdentity(guest, this.resolveTabNavigationUrl(guest))
    )
    return (
      metricsApplied &&
      touchApplied &&
      identityApplied &&
      this.webContentsIdByTabId.get(browserTabId) === webContentsId
    )
  }

  private async runViewportEmulationStep(
    browserTabId: string,
    step: string,
    send: () => Promise<unknown>
  ): Promise<boolean> {
    try {
      return (await send()) !== false
    } catch (error) {
      console.warn(`[browser-manager] setViewportOverride: ${step} failed`, {
        browserTabId,
        error: error instanceof Error ? error.message : String(error)
      })
      return false
    }
  }
}
