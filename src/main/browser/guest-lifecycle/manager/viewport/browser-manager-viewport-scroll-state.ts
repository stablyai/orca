import { webContents } from 'electron'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import { BROWSER_AGENT_VIEWPORT_CHANNEL } from '../../../../../shared/browser/automation/browser-agent-activity-contract'
import type {
  BrowserViewportOverride,
  BrowserViewportScrollState
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  recordViewportRecoveryOutcome as recordRecoveryOutcome,
  restoreViewerViewportOnRelease as runViewerViewportRelease,
  withDeferredSettingFailure as attachDeferredSettingFailure
} from './browser-manager-viewport-recovery'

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

export abstract class BrowserManagerViewportScrollState {
  protected readonly viewerSize = new WeakMap<Electron.WebContents, { epoch?: number }>()
  protected readonly rendererWebContentsIdByTabId = new Map<string, number>()
  // Panning follows requested metrics; identity follows applied metrics, both fenced to one guest.
  protected readonly viewportPresetByTabId = new Map<string, ViewportPresetState>()
  protected readonly viewportScrollStateByTabId = new Map<string, BrowserViewportScrollState>()
  // Main alone owns an agent's size, which outlives loads and guest swaps; renderers mirror it.
  protected readonly agentViewportByTabId = new Map<string, HeldAgentViewport>()
  // The pane's own last request, which an agent's reset restores.
  protected readonly paneViewportByTabId = new Map<string, BrowserViewportOverride | null>()
  protected readonly transientAgentViewportTabIds = new Set<string>() // Unheld; cleared on load.

  /** Holds (or with null drops) an agent's size and tells the page's renderer, its mirror. */
  protected setHeldAgentViewport(browserTabId: string, held: HeldAgentViewport | null): void {
    if (held) {
      this.agentViewportByTabId.set(browserTabId, held)
    } else if (!this.agentViewportByTabId.delete(browserTabId)) {
      return
    }
    this.sendHeldAgentViewport(browserTabId, held?.override ?? null)
  }

  /** Also resent on a held page's loads, so a reloaded renderer's empty mirror catches up. */
  protected sendHeldAgentViewport(
    browserTabId: string,
    override: BrowserViewportOverride | null
  ): void {
    try {
      this.resolveRendererForBrowserTab(browserTabId)?.send(BROWSER_AGENT_VIEWPORT_CHANNEL, {
        browserPageId: browserTabId,
        override
      })
    } catch {
      // Disposed frames throw; the next load's reapply sends it again.
    }
  }

  /** Offscreen guests have no pane to reapply on load; a swapped-in one gets the held size here. */
  protected onOffscreenGuestRegistered(_browserTabId: string, _guestWebContentsId: number): void {}

  protected isViewportPresetActive(browserTabId: string, guestWebContentsId: number): boolean {
    const state = this.viewportPresetByTabId.get(browserTabId)
    return state?.guestWebContentsId === guestWebContentsId && state.requested !== null
  }

  setViewportScrollState(
    browserTabId: string,
    rendererWebContentsId: number,
    state: BrowserViewportScrollState
  ): void {
    if (this.rendererWebContentsIdByTabId.get(browserTabId) !== rendererWebContentsId) {
      return
    }
    if (
      ![state.scrollLeft, state.scrollTop, state.maxScrollLeft, state.maxScrollTop].every(
        (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
      )
    ) {
      return
    }
    this.viewportScrollStateByTabId.set(browserTabId, state)
  }

  recordViewportScrollDelta(browserTabId: string, deltaX: number, deltaY: number): void {
    const state = this.viewportScrollStateByTabId.get(browserTabId)
    if (!state) {
      return
    }
    this.viewportScrollStateByTabId.set(browserTabId, {
      ...state,
      scrollLeft: Math.min(state.maxScrollLeft, Math.max(0, state.scrollLeft + deltaX)),
      scrollTop: Math.min(state.maxScrollTop, Math.max(0, state.scrollTop + deltaY))
    })
  }

  protected canViewportScroll(browserTabId: string, mouse: Electron.MouseWheelInputEvent): boolean {
    const state = this.viewportScrollStateByTabId.get(browserTabId)
    if (!state) {
      return false
    }
    const deltaX = typeof mouse.deltaX === 'number' ? mouse.deltaX : 0
    const deltaY = typeof mouse.deltaY === 'number' ? mouse.deltaY : 0
    const canScrollAxis = (delta: number, position: number, maximum: number): boolean => {
      if (delta < 0) {
        return position > 0
      }
      if (delta > 0) {
        return position < maximum
      }
      return false
    }
    return (
      canScrollAxis(deltaX, state.scrollLeft, state.maxScrollLeft) ||
      canScrollAxis(deltaY, state.scrollTop, state.maxScrollTop)
    )
  }

  protected recordViewport(tab: string, size: Size, remote: boolean, guest?: number): void {
    const previous = this.viewportPresetByTabId.get(tab)
    // Keep a legacy size until a replacement succeeds. Remote requests need final authorization.
    const retainCurrent = remote || this.transientAgentViewportTabIds.has(tab)
    const prior = previous?.guestWebContentsId === guest ? previous : undefined
    const requested = retainCurrent ? (prior?.requested ?? null) : size
    if (guest !== undefined) {
      const base = prior ?? { guestWebContentsId: guest, applied: null }
      this.viewportPresetByTabId.set(tab, { ...base, requested })
    }
    this.clearStaleScrollBounds(tab, previous?.requested, requested)
  }

  protected clearStaleScrollBounds(tab: string, before: Size | undefined, after: Size): void {
    // Discard stale wheel bounds until the renderer re-reports them; a same-size request never would.
    if (before?.width !== after?.width || before?.height !== after?.height) {
      this.viewportScrollStateByTabId.delete(tab)
    }
  }

  protected recordDeferredMetrics(tab: string, guestId: number, deferred?: boolean): void {
    const preset = this.viewportPresetByTabId.get(tab)
    if (deferred !== undefined && preset?.guestWebContentsId === guestId) {
      preset.deferred = deferred
    }
  }

  protected clearStaleViewportSettingsForGuest(tab: string, guestId: number): void {
    const preset = this.viewportPresetByTabId.get(tab)
    if (preset?.guestWebContentsId === guestId) {
      delete preset.stale
    }
  }

  protected restoreViewerViewportOnRelease(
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
      presets: this.viewportPresetByTabId,
      transientTabs: this.transientAgentViewportTabIds,
      heldByTab: this.agentViewportByTabId,
      clearScrollState: () => this.viewportScrollStateByTabId.delete(tab),
      presetForRestore: () => this.presetForRestore(tab, guest.id),
      enqueueOp,
      apply
    })
  }

  protected withDeferredSettingFailure(
    tab: string,
    guest: Electron.WebContents,
    options: ApplyViewportOptions
  ): ApplyViewportOptions {
    return attachDeferredSettingFailure(this.viewportPresetByTabId, tab, guest, options)
  }

  protected recordViewportRecoveryOutcome(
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
      this.viewportPresetByTabId,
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

  protected recordTransientViewport(
    tab: string,
    guestId: number,
    override: BrowserViewportOverride
  ): void {
    const previous = this.viewportPresetByTabId.get(tab)
    this.clearStaleScrollBounds(tab, previous?.requested, override)
    const sameGuest = previous?.guestWebContentsId === guestId
    const stale =
      sameGuest && previous.stale?.identity !== undefined
        ? { identity: previous.stale.identity, ...(previous.stale.device ? { device: true } : {}) }
        : undefined
    this.viewportPresetByTabId.set(tab, {
      guestWebContentsId: guestId,
      requested: override,
      applied: sameGuest ? previous.applied : null,
      ...(stale ? { stale } : {})
    })
  }

  protected presetForRestore(tab: string, guestId: number): ViewportPresetState | undefined {
    const preset = this.viewportPresetByTabId.get(tab)
    return preset?.guestWebContentsId === guestId &&
      (preset.requested || preset.deferred || preset.stale)
      ? preset
      : undefined
  }

  protected recordDetachedViewport(tab: string, guest: Electron.WebContents): void {
    this.viewerSize.set(guest, { epoch: cdp.readGuestDeviceMetricsEpoch(guest) })
    this.clearStaleViewportSettingsForGuest(tab, guest.id)
    this.recordAppliedViewportOverride(tab, guest.id, null)
    const preset = this.presetForRestore(tab, guest.id)
    if (preset) {
      preset.deferred = true
      preset.detachedAt = cdp.readSettingsEpoch()
    }
  }

  protected recordAppliedViewportOverride(
    browserTabId: string,
    guestWebContentsId: number,
    applied: BrowserViewportOverride | null
  ): void {
    const preset = this.viewportPresetByTabId.get(browserTabId)
    if (preset?.guestWebContentsId === guestWebContentsId) {
      this.viewportPresetByTabId.set(browserTabId, { ...preset, applied })
    }
  }

  protected resolveRendererForBrowserTab(browserTabId: string): Electron.WebContents | null {
    const rendererWebContentsId = this.rendererWebContentsIdByTabId.get(browserTabId)
    if (!rendererWebContentsId) {
      return null
    }
    const renderer = webContents.fromId(rendererWebContentsId)
    if (!renderer || renderer.isDestroyed()) {
      return null
    }
    return renderer
  }
}
