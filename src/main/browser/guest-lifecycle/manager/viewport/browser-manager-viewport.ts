import { randomUUID } from 'node:crypto'
import { noteViewportOnlyDebuggerAttach } from '../../../cdp/debugger/electron-debugger-lease'
import { ipcMain, webContents } from 'electron'
import {
  BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID,
  buildBrowserAnnotationViewportBridgeScript
} from '../../../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import type { BrowserAnnotationViewportBridgeOptions } from '../../../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import type { BrowserViewportOverride } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  BROWSER_SCREENCAST_VIEWPORT_CHANNEL,
  BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL
} from '../../../../../shared/browser/runtime/runtime-browser-screencast-contracts'
import * as viewport from '../../../cdp/debugger/guest-cdp-command'
import { assertRemoteCliBrowserAccess } from '../../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import { sendDebuggerCommand } from '../../../cdp/screencast/browser-screencast-debugger-command'
import { touchEmulationParams } from '../../../cdp/input/guest-touch-emulation'
import { BrowserManagerAgentViewport } from './browser-manager-agent-viewport'
import type { ApplyViewportOptions } from './browser-manager-viewport-scroll-state'

// Renderer answers on the next animation frame (~16ms); cap waits for throttled or hidden windows.
const SCREENCAST_HOST_VIEWPORT_READY_TIMEOUT_MS = 250

export abstract class BrowserManagerViewport extends BrowserManagerAgentViewport {
  private readonly viewerSize = new WeakMap<Electron.WebContents, { epoch?: number }>()

  /** Sizes a webview's hosting box to an active screencast viewport so wider clients aren't cropped; null restores desktop sizing. */
  async setScreencastViewportInPane(
    browserPageId: string,
    guestWebContentsId: number,
    size: { width: number; height: number } | null,
    options?: { deadlineAt?: number; restorePreset?: boolean }
  ): Promise<boolean> {
    const renderer = this.resolveRendererForBrowserTab(browserPageId)
    const guest = webContents.fromId(guestWebContentsId)
    if (size === null) {
      const gen = guest && this.viewerSize.get(guest)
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
        // A second release from an unsized observer shares the first release's cutoff.
        const epoch = ((gen ?? {}).epoch ??= cdp.readGuestDeviceMetricsEpoch(guest))
        let latest = epoch
        const onMetricsApplied = (value: number): void => {
          latest = value
        }
        const enqueue = (ready: () => boolean): Promise<boolean> =>
          this.enqueueViewportOp(browserPageId, async () => {
            const current = (): boolean => this.viewerSize.get(guest) === gen
            const preset = current() && this.presetForRestore(browserPageId, guestWebContentsId)
            // A redundant release must not displace a pending restore.
            const owed = preset && (options?.restorePreset || preset.deferred)
            if (!owed || !ready() || (latest !== epoch && preset.detachedAt === undefined)) {
              return true
            }
            this.viewportScrollStateByTabId.delete(browserPageId)
            // A debugger detach clears touch and identity along with metrics.
            const transient = this.transientAgentViewportTabIds.has(browserPageId)
            const touch = preset.detachedAt
            const held = this.agentViewportByTabId.get(browserPageId)
            const restore = (): Promise<boolean> =>
              this.doSetViewportOverrideImpl(browserPageId, preset.requested, guestWebContentsId, {
                keepUserAgent: touch === undefined ? held?.keepUserAgent : transient,
                identityPreset: transient ? preset.applied : undefined,
                metrics: touch === undefined ? 'only' : latest === epoch ? undefined : 'preserve',
                attempt: { onMetricsApplied },
                rollback: { touch, identity: touch, onMetricsApplied },
                restoreEpoch: epoch
              })
            return (await restore()) || !current() || !ready() || restore()
          })
        return (await cdp.restoreViewerMetrics(guest, () => latest, enqueue)) && delivered
      }
      return delivered
    }
    if (!guest) {
      return false
    }
    this.viewerSize.set(guest, {})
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

  protected override async enqueueViewportOp(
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

  protected override async doSetViewportOverrideImpl(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    expectedWebContentsId: number | undefined,
    options: ApplyViewportOptions = {}
  ): Promise<boolean> {
    const { errors, metrics, identityPreset = override, attempt, restoreEpoch } = options
    const webContentsId = this.webContentsIdByTabId.get(browserTabId)
    if (!webContentsId || webContentsId !== expectedWebContentsId) {
      errors?.push('The page was replaced or closed')
      return false
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      this.unregisterGuest(browserTabId)
      errors?.push('The page was closed')
      return false
    }

    try {
      if (!guest.debugger.isAttached()) {
        if (override === null) {
          this.recordDeferredMetrics(browserTabId, webContentsId, false)
          this.recordAppliedViewportOverride(browserTabId, webContentsId, null)
          if (!this.hasTabIdentityOverrideWork(guest, this.resolveTabNavigationUrl(guest))) {
            return true
          }
        }
        guest.debugger.attach('1.3')
        noteViewportOnlyDebuggerAttach(guest)
        this.invalidateGuestMemoryProtection(guest)
      }
    } catch (err) {
      console.warn('[browser-manager] setViewportOverride: failed to attach debugger', {
        browserTabId,
        webContentsId,
        error: err instanceof Error ? err.message : String(err)
      })
      errors?.push(err instanceof Error ? err.message : String(err))
      return false
    }

    const touch = touchEmulationParams(override?.mobile === true)
    const current = (): boolean => this.webContentsIdByTabId.get(browserTabId) === webContentsId
    const step = (name: string, send: () => Promise<unknown>): Promise<boolean> =>
      current()
        ? this.runViewportEmulationStep(browserTabId, name, send, errors)
        : Promise.resolve(false)
    const deferred = metrics === 'preserve' ? undefined : viewport.viewerOwnsViewport(guest)
    const metricsApplied =
      deferred !== false ||
      (await step('device metrics', () =>
        viewport.sendGuestViewportOverride(guest, override, attempt?.onMetricsApplied, restoreEpoch)
      ))
    // Record before awaiting again so a later detach cannot be overwritten by stale applied metrics.
    // A kept device user agent stays the page's identity, so Orca's mobile one must not follow.
    if (metricsApplied) {
      this.recordDeferredMetrics(browserTabId, webContentsId, deferred)
      const identity = options.keepUserAgent ? null : identityPreset
      this.recordAppliedViewportOverride(browserTabId, webContentsId, identity)
    }
    // A viewer changes only metrics. Leave newer touch and identity settings alone on disconnect.
    if (metrics === 'only') {
      return metricsApplied
    }
    assertRemoteCliBrowserAccess(webContentsId)
    const preset = this.viewportPresetByTabId.get(browserTabId)
    const touchApplied =
      metricsApplied &&
      (await cdp.applyViewportSetting(guest, 'touch', options, () =>
        step('touch emulation', () =>
          sendDebuggerCommand(guest.debugger, 'Emulation.setTouchEmulationEnabled', touch)
        )
      ))
    if (!current()) {
      return false
    }
    // Match identity to accepted device metrics even when the requested preset fails.
    assertRemoteCliBrowserAccess(webContentsId)
    const identityApplied =
      options.keepUserAgent ||
      (!metricsApplied && attempt?.identity === undefined) ||
      (await cdp.applyViewportSetting(guest, 'identity', options, () =>
        step('identity', () => {
          const url = this.resolveTabNavigationUrl(guest)
          return options.rollback?.device && !this.hasTabIdentityOverrideWork(guest, url)
            ? this.writeCdpUserAgentOverride(guest, { userAgent: '' })
            : this.retargetTabIdentity(guest, url)
        })
      ))
    const applied = metricsApplied && touchApplied && identityApplied && current()
    if (applied && !metrics && preset?.guestWebContentsId === webContentsId) {
      delete preset.detachedAt
    }
    return applied
  }

  private async runViewportEmulationStep(
    browserTabId: string,
    step: string,
    send: () => Promise<unknown>,
    errors?: string[]
  ): Promise<boolean> {
    try {
      if ((await send()) !== false) {
        return true
      }
      errors?.push(`Could not apply the page's ${step}`)
      return false
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[browser-manager] setViewportOverride: ${step} failed`, {
        browserTabId,
        error: message
      })
      errors?.push(message)
      return false
    }
  }
}
