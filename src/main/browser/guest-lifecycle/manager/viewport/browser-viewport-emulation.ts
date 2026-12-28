import { webContents } from 'electron'
import type { BrowserViewportOverride } from '#shared/browser/workspaces/browser-workspace-types'
import { errorMessage } from '#shared/errors/error-message'
import { noteViewportOnlyDebuggerAttach } from '../../../cdp/debugger/electron-debugger-lease'
import * as viewport from '../../../cdp/debugger/guest-cdp-command'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import { applyViewportTouchSettings } from '../../../cdp/input/guest-touch-emulation'
import { sendDebuggerCommand } from '../../../cdp/screencast/browser-screencast-debugger-command'
import { assertRemoteCliBrowserAccess } from '../../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { BrowserPendingNavigations } from '../navigation/browser-pending-navigations'
import type { BrowserTabUserAgents } from '../navigation/browser-tab-user-agents'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserGuestMemoryProtection } from '../registration/browser-guest-memory-protection'
import type { ApplyViewportOptions, BrowserViewportRecords } from './browser-viewport-records'

/** Puts a size, touch and identity on a page's guest over CDP, one operation per page at a time. */
export class BrowserViewportEmulation {
  // Serialize viewport changes so rapid toggles cannot interleave CDP commands.
  private readonly opsByPageId = new Map<string, Promise<unknown>>()

  constructor(
    private readonly guests: Pick<BrowserGuestLookup, 'guestIdByPageId'>,
    private readonly records: Pick<
      BrowserViewportRecords,
      | 'preset'
      | 'recordDeferredMetrics'
      | 'clearStaleViewportSettingsForGuest'
      | 'recordAppliedViewportOverride'
      | 'withDeferredSettingFailure'
      | 'recordViewportRecoveryOutcome'
    >,
    private readonly userAgents: Pick<
      BrowserTabUserAgents,
      'hasOverrideWork' | 'write' | 'retarget'
    >,
    private readonly navigations: Pick<BrowserPendingNavigations, 'tabUrl'>,
    private readonly memory: Pick<BrowserGuestMemoryProtection, 'invalidate'>,
    private readonly unregisterPage: (browserPageId: string) => void
  ) {}

  forgetPage(browserPageId: string): void {
    this.opsByPageId.delete(browserPageId)
  }

  async enqueue(browserTabId: string, task: () => Promise<boolean>): Promise<boolean> {
    const prev = this.opsByPageId.get(browserTabId) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(task)
    this.opsByPageId.set(browserTabId, next)
    try {
      return await next
    } finally {
      // A later request may own the tail; deleting it would break serialization.
      if (this.opsByPageId.get(browserTabId) === next) {
        this.opsByPageId.delete(browserTabId)
      }
    }
  }

  async apply(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    expectedWebContentsId: number | undefined,
    options: ApplyViewportOptions = {}
  ): Promise<boolean> {
    const { errors, metrics, identityPreset = override, attempt, restoreEpoch } = options
    const webContentsId = this.guests.guestIdByPageId.get(browserTabId)
    if (!webContentsId || webContentsId !== expectedWebContentsId) {
      errors?.push('The page was replaced or closed')
      return false
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      this.unregisterPage(browserTabId)
      errors?.push('The page was closed')
      return false
    }

    try {
      if (!guest.debugger.isAttached()) {
        if (override === null) {
          this.records.recordDeferredMetrics(browserTabId, webContentsId, false)
          this.records.clearStaleViewportSettingsForGuest(browserTabId, webContentsId)
          this.records.recordAppliedViewportOverride(browserTabId, webContentsId, null)
          if (!this.userAgents.hasOverrideWork(guest, this.navigations.tabUrl(guest))) {
            return true
          }
        }
        guest.debugger.attach('1.3')
        noteViewportOnlyDebuggerAttach(guest)
        this.memory.invalidate(guest)
      }
    } catch (err) {
      console.warn('[browser-manager] setViewportOverride: failed to attach debugger', {
        browserTabId,
        webContentsId,
        error: errorMessage(err)
      })
      errors?.push(errorMessage(err))
      return false
    }

    const current = (): boolean => this.guests.guestIdByPageId.get(browserTabId) === webContentsId
    const step = (name: string, send: () => Promise<unknown>): Promise<boolean> =>
      current() ? this.runStep(browserTabId, name, send, errors) : Promise.resolve(false)
    const deferred = metrics === 'preserve' ? undefined : viewport.viewerOwnsViewport(guest)
    const metricsApplied =
      deferred !== false ||
      (await step('device metrics', () =>
        viewport.sendGuestViewportOverride(guest, override, attempt?.onMetricsApplied, restoreEpoch)
      ))
    // Record before awaiting again so a later detach cannot be overwritten by stale applied metrics.
    // A kept device user agent stays the page's identity, so Orca's mobile one must not follow.
    if (metricsApplied) {
      this.records.recordDeferredMetrics(browserTabId, webContentsId, deferred)
      const identity = options.keepUserAgent ? null : identityPreset
      this.records.recordAppliedViewportOverride(browserTabId, webContentsId, identity)
    }
    // A viewer changes only metrics. Leave newer touch and identity settings alone on disconnect.
    if (metrics === 'only') {
      return metricsApplied
    }
    assertRemoteCliBrowserAccess(webContentsId)
    const settingOptions = this.records.withDeferredSettingFailure(browserTabId, guest, options)
    const { touchApplied, mouseApplied } = metricsApplied
      ? await applyViewportTouchSettings(override?.mobile === true, (kind, name, method, params) =>
          cdp.applyViewportSetting(guest, kind, settingOptions, () =>
            step(name, () => sendDebuggerCommand(guest.debugger, method, params))
          )
        )
      : { touchApplied: false, mouseApplied: false }
    if (!current()) {
      return false
    }
    // Match identity to accepted device metrics even when the requested preset fails.
    assertRemoteCliBrowserAccess(webContentsId)
    const identityApplied =
      options.keepUserAgent ||
      (!metricsApplied && attempt?.identity === undefined) ||
      (await cdp.applyViewportSetting(guest, 'identity', settingOptions, () =>
        step('identity', () => {
          const url = this.navigations.tabUrl(guest)
          const clearDevice =
            options.rollback?.device || this.records.preset(browserTabId)?.stale?.device
          return clearDevice && !this.userAgents.hasOverrideWork(guest, url)
            ? this.userAgents.write(guest, { userAgent: '' })
            : this.userAgents.retarget(guest, url)
        })
      ))
    const applied = metricsApplied && touchApplied && mouseApplied && identityApplied && current()
    this.records.recordViewportRecoveryOutcome(
      browserTabId,
      guest,
      settingOptions,
      metricsApplied,
      touchApplied,
      identityApplied,
      applied,
      mouseApplied
    )
    return applied
  }

  private async runStep(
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
      const message = errorMessage(error)
      console.warn(`[browser-manager] setViewportOverride: ${step} failed`, {
        browserTabId,
        error: message
      })
      errors?.push(message)
      return false
    }
  }
}
