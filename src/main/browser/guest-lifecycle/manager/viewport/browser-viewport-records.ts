import { BROWSER_AGENT_VIEWPORT_CHANNEL } from '#shared/browser/automation/browser-agent-activity-contract'
import type { BrowserViewportOverride } from '#shared/browser/workspaces/browser-workspace-types'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import {
  recordViewportRecoveryOutcome as recordRecoveryOutcome,
  restoreViewerViewportOnRelease as runViewerViewportRelease,
  withDeferredSettingFailure as attachDeferredSettingFailure
} from './browser-viewport-recovery'
import type { BrowserViewportScroll } from './browser-viewport-scroll'

/** A user pick drops an agent's size, a load keeps it, an agent's holds it, a reset restores the pane's. */
export type BrowserViewportOverrideSource = 'user' | 'load' | 'agent' | 'reset'

export type BrowserViewportOverrideOptions = {
  source?: BrowserViewportOverrideSource
  errors?: string[]
  device?: { live: boolean; identity: number }
}

export type ApplyViewportOptions = {
  errors?: string[]
  keepUserAgent?: boolean
  metrics?: 'only' | 'preserve'
  restoreEpoch?: number
  attempt?: cdp.ViewportAttempt
  rollback?: cdp.ViewportAttempt
  /** Transient sizes leave the held preset's mobile identity unchanged. */
  identityPreset?: BrowserViewportOverride | null
}

type Size = BrowserViewportOverride | null
export type ViewportPresetState = {
  guestWebContentsId: number
  requested: BrowserViewportOverride | null
  deferred?: boolean
  detachedAt?: number
  /** Settings mutated by a failed request whose rollback did not finish; cleared once restored. */
  stale?: { touch?: number; mouse?: number; identity?: number; device?: boolean }
  /** Metrics Chromium accepted for this guest, independent of the requested preset. */
  applied: BrowserViewportOverride | null
}

export type HeldAgentViewport = {
  override: BrowserViewportOverride
  /** The guest's session when it was set; another session (SSH route, profile) is another page. */
  session: Electron.Session
  /** `set device` keeps agent-browser's device user agent instead of Orca's. */
  keepUserAgent: boolean
}

/** Which size each page was asked for, by its pane or an agent, and which its guest accepted. */
export class BrowserViewportRecords {
  /** Guests a remote viewer sizes; the object marks one viewer session. */
  private readonly viewerSize = new WeakMap<Electron.WebContents, { epoch?: number }>()
  // Panning follows requested metrics; identity follows applied metrics, both fenced to one guest.
  private readonly presetByPageId = new Map<string, ViewportPresetState>()
  // Main alone owns an agent's size, which outlives loads and guest swaps; renderers mirror it.
  private readonly agentViewportByPageId = new Map<string, HeldAgentViewport>()
  // The pane's own last request, which an agent's reset restores.
  private readonly paneViewportByPageId = new Map<string, BrowserViewportOverride | null>()
  private readonly transientPageIds = new Set<string>() // Unheld; cleared on load.

  constructor(
    private readonly guests: Pick<BrowserGuestLookup, 'rendererForPage'>,
    private readonly scroll: Pick<BrowserViewportScroll, 'forget' | 'clear'>,
    private readonly onApplied: (guestWebContentsId: number) => void
  ) {}

  preset(browserPageId: string): ViewportPresetState | undefined {
    return this.presetByPageId.get(browserPageId)
  }

  agentViewport(browserPageId: string): HeldAgentViewport | undefined {
    return this.agentViewportByPageId.get(browserPageId)
  }

  paneViewport(browserPageId: string): BrowserViewportOverride | null {
    return this.paneViewportByPageId.get(browserPageId) ?? null
  }

  setPaneViewport(browserPageId: string, override: BrowserViewportOverride | null): void {
    this.paneViewportByPageId.set(browserPageId, override)
  }

  hasTransient(browserPageId: string): boolean {
    return this.transientPageIds.has(browserPageId)
  }

  markTransient(browserPageId: string): void {
    this.transientPageIds.add(browserPageId)
  }

  endTransient(browserPageId: string): boolean {
    return this.transientPageIds.delete(browserPageId)
  }

  /** Orca's own identity stands in once the device user agent went with its CDP session. */
  dropKeptUserAgent(browserPageId: string, held: HeldAgentViewport): void {
    this.agentViewportByPageId.set(browserPageId, { ...held, keepUserAgent: false })
  }

  setRequested(
    browserPageId: string,
    current: ViewportPresetState,
    requested: BrowserViewportOverride | null
  ): void {
    this.clearStaleScrollBounds(browserPageId, current.requested, requested)
    this.presetByPageId.set(browserPageId, { ...current, requested })
  }

  viewerSession(guest: Electron.WebContents): { epoch?: number } | undefined {
    return this.viewerSize.get(guest)
  }

  beginViewerSession(guest: Electron.WebContents): void {
    this.viewerSize.set(guest, {})
  }

  /** The page's guest was replaced or is gone; what the pane and an agent asked for stays. */
  forgetGuest(browserPageId: string): void {
    this.presetByPageId.delete(browserPageId)
    this.scroll.forget(browserPageId)
  }

  closePage(browserPageId: string): void {
    this.setHeldAgentViewport(browserPageId, null)
    this.paneViewportByPageId.delete(browserPageId)
    this.transientPageIds.delete(browserPageId)
  }

  clear(): void {
    this.presetByPageId.clear()
    this.scroll.clear()
    this.agentViewportByPageId.clear()
    this.paneViewportByPageId.clear()
    this.transientPageIds.clear()
  }

  /** Holds (or with null drops) an agent's size and tells the page's renderer, its mirror. */
  setHeldAgentViewport(browserTabId: string, held: HeldAgentViewport | null): void {
    if (held) {
      this.agentViewportByPageId.set(browserTabId, held)
    } else if (!this.agentViewportByPageId.delete(browserTabId)) {
      return
    }
    this.sendHeldAgentViewport(browserTabId, held?.override ?? null)
  }

  /** Also resent on a held page's loads, so a reloaded renderer's empty mirror catches up. */
  sendHeldAgentViewport(browserTabId: string, override: BrowserViewportOverride | null): void {
    try {
      this.guests.rendererForPage(browserTabId)?.send(BROWSER_AGENT_VIEWPORT_CHANNEL, {
        browserPageId: browserTabId,
        override
      })
    } catch {
      // Disposed frames throw; the next load's reapply sends it again.
    }
  }

  isViewportPresetActive(browserTabId: string, guestWebContentsId: number): boolean {
    const state = this.presetByPageId.get(browserTabId)
    return state?.guestWebContentsId === guestWebContentsId && state.requested !== null
  }

  recordViewport(tab: string, size: Size, remote: boolean, guest?: number): void {
    const previous = this.presetByPageId.get(tab)
    // Keep a legacy size until a replacement succeeds. Remote requests need final authorization.
    const retainCurrent = remote || this.transientPageIds.has(tab)
    const prior = previous?.guestWebContentsId === guest ? previous : undefined
    const requested = retainCurrent ? (prior?.requested ?? null) : size
    if (guest !== undefined) {
      const base = prior ?? { guestWebContentsId: guest, applied: null }
      this.presetByPageId.set(tab, { ...base, requested })
    }
    this.clearStaleScrollBounds(tab, previous?.requested, requested)
  }

  private clearStaleScrollBounds(tab: string, before: Size | undefined, after: Size): void {
    // Discard stale wheel bounds until the renderer re-reports them; a same-size request never would.
    if (before?.width !== after?.width || before?.height !== after?.height) {
      this.scroll.forget(tab)
    }
  }

  recordDeferredMetrics(tab: string, guestId: number, deferred?: boolean): void {
    const preset = this.presetByPageId.get(tab)
    if (deferred !== undefined && preset?.guestWebContentsId === guestId) {
      preset.deferred = deferred
    }
  }

  clearStaleViewportSettingsForGuest(tab: string, guestId: number): void {
    const preset = this.presetByPageId.get(tab)
    if (preset?.guestWebContentsId === guestId) {
      delete preset.stale
    }
  }

  restoreViewerViewportOnRelease(
    tab: string,
    guest: Electron.WebContents,
    gen: { epoch?: number } | undefined,
    restorePreset: boolean | undefined,
    enqueueOp: (task: () => Promise<boolean>) => Promise<boolean>,
    apply: (
      requested: BrowserViewportOverride | null,
      options: ApplyViewportOptions
    ) => Promise<boolean>
  ): Promise<boolean> {
    return runViewerViewportRelease({
      tab,
      guest,
      gen,
      restorePreset,
      viewerSize: this.viewerSize,
      presets: this.presetByPageId,
      transientTabs: this.transientPageIds,
      heldByTab: this.agentViewportByPageId,
      clearScrollState: () => this.scroll.forget(tab),
      presetForRestore: () => this.presetForRestore(tab, guest.id),
      enqueueOp,
      apply
    })
  }

  withDeferredSettingFailure(
    tab: string,
    guest: Electron.WebContents,
    options: ApplyViewportOptions
  ): ApplyViewportOptions {
    return attachDeferredSettingFailure(this.presetByPageId, tab, guest, options)
  }

  recordViewportRecoveryOutcome(
    tab: string,
    guest: Electron.WebContents,
    options: ApplyViewportOptions,
    metricsApplied: boolean,
    touchApplied: boolean,
    identityApplied: boolean,
    applied: boolean,
    mouseApplied = touchApplied
  ): void {
    recordRecoveryOutcome(
      this.presetByPageId,
      tab,
      guest,
      options,
      metricsApplied,
      touchApplied,
      identityApplied,
      applied,
      mouseApplied
    )
  }

  recordTransientViewport(tab: string, guestId: number, override: BrowserViewportOverride): void {
    const previous = this.presetByPageId.get(tab)
    this.clearStaleScrollBounds(tab, previous?.requested, override)
    const sameGuest = previous?.guestWebContentsId === guestId
    const stale =
      sameGuest && previous.stale?.identity !== undefined
        ? { identity: previous.stale.identity, ...(previous.stale.device ? { device: true } : {}) }
        : undefined
    this.presetByPageId.set(tab, {
      guestWebContentsId: guestId,
      requested: override,
      applied: sameGuest ? previous.applied : null,
      ...(stale ? { stale } : {})
    })
  }

  private presetForRestore(tab: string, guestId: number): ViewportPresetState | undefined {
    const preset = this.presetByPageId.get(tab)
    return preset?.guestWebContentsId === guestId &&
      (preset.requested || preset.deferred || preset.stale)
      ? preset
      : undefined
  }

  recordDetachedViewport(tab: string, guest: Electron.WebContents): void {
    this.viewerSize.set(guest, { epoch: cdp.readGuestDeviceMetricsEpoch(guest) })
    this.clearStaleViewportSettingsForGuest(tab, guest.id)
    this.recordAppliedViewportOverride(tab, guest.id, null)
    const preset = this.presetForRestore(tab, guest.id)
    if (preset) {
      preset.deferred = true
      preset.detachedAt = cdp.readSettingsEpoch()
    }
  }

  recordAppliedViewportOverride(
    browserTabId: string,
    guestWebContentsId: number,
    applied: BrowserViewportOverride | null
  ): void {
    const preset = this.presetByPageId.get(browserTabId)
    if (preset?.guestWebContentsId === guestWebContentsId) {
      this.presetByPageId.set(browserTabId, { ...preset, applied })
    }
    this.onApplied(guestWebContentsId)
  }
}
