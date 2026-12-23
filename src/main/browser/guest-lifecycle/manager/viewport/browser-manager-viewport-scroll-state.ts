import { webContents } from 'electron'
import { readSettingsEpoch, type ViewportAttempt } from '../../../cdp/debugger/guest-cdp-metrics'
import { BROWSER_AGENT_VIEWPORT_CHANNEL } from '../../../../../shared/browser/automation/browser-agent-activity-contract'
import type {
  BrowserViewportOverride,
  BrowserViewportScrollState
} from '../../../../../shared/browser/workspaces/browser-workspace-types'

/** A user pick drops an agent's size, a load keeps it, an agent's holds it, a reset restores the pane's. */
export type BrowserViewportOverrideSource = 'user' | 'load' | 'agent' | 'reset'

export type BrowserViewportOverrideOptions = {
  source?: BrowserViewportOverrideSource
  errors?: string[]
  /** With source 'agent': keep the page's user agent, as `set device` sets its own. */
  keepUserAgent?: boolean
}

export type ApplyViewportOptions = Omit<BrowserViewportOverrideOptions, 'source'> & {
  metrics?: 'only' | 'preserve'
  restoreEpoch?: number
  attempt?: ViewportAttempt
  rollback?: ViewportAttempt
  /** Transient sizes leave the held preset's mobile identity unchanged. */
  identityPreset?: BrowserViewportOverride | null
}

type ViewportPresetState = {
  guestWebContentsId: number
  requested: BrowserViewportOverride | null
  deferred?: boolean
  detachedAt?: number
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

  protected recordViewportRequest(
    browserTabId: string,
    guestId: number | undefined,
    override: BrowserViewportOverride | null,
    remote: boolean
  ): void {
    const previous = this.viewportPresetByTabId.get(browserTabId)
    // Keep a legacy size until a replacement succeeds. Remote requests also need final authorization.
    const retainCurrent = remote || this.transientAgentViewportTabIds.has(browserTabId)
    const prior = previous?.guestWebContentsId === guestId ? previous : undefined
    const requested = retainCurrent ? (prior?.requested ?? null) : override
    if (guestId !== undefined) {
      this.viewportPresetByTabId.set(browserTabId, {
        guestWebContentsId: guestId,
        requested,
        applied: prior?.applied ?? null,
        deferred: prior?.deferred
      })
    }
    this.clearChangedScrollBounds(browserTabId, previous?.requested, requested)
  }

  protected clearChangedScrollBounds(
    browserTabId: string,
    previous: BrowserViewportOverride | null | undefined,
    override: BrowserViewportOverride | null
  ): void {
    // Discard stale wheel bounds until the renderer re-reports them; a same-size request never would.
    if (previous?.width !== override?.width || previous?.height !== override?.height) {
      this.viewportScrollStateByTabId.delete(browserTabId)
    }
  }

  protected recordDeferredMetrics(
    tab: string,
    guestId: number,
    deferred: boolean | undefined
  ): void {
    const preset = this.viewportPresetByTabId.get(tab)
    if (deferred !== undefined && preset?.guestWebContentsId === guestId) {
      preset.deferred = deferred
    }
  }

  protected presetForRestore(tab: string, guestId: number): ViewportPresetState | undefined {
    const preset = this.viewportPresetByTabId.get(tab)
    return preset?.guestWebContentsId === guestId && (preset.requested || preset.deferred)
      ? preset
      : undefined
  }

  protected recordDetachedViewport(tab: string, guest: number): void {
    this.recordAppliedViewportOverride(tab, guest, null)
    const preset = this.presetForRestore(tab, guest)
    if (preset) {
      preset.deferred = true
      preset.detachedAt = readSettingsEpoch()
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
