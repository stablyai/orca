import type { AgentBrowserOfflineState as OfflineState } from '../../../browser/agent-browser/protocol/agent-browser-offline'
import { BrowserError } from '../../../browser/browser-error'
import type { AgentBrowserTab } from './external-chromium-browser-session'
import type { ExternalChromiumPageRecord } from './external-chromium-tab-projection'

/** Tracks per-page and default offline state across agent-browser restarts and relaunches. */
export class ExternalChromiumOfflineTracker {
  private pages = new WeakMap<ExternalChromiumPageRecord, OfflineState>()
  private firstTarget?: { tabId: string; targetId: string }
  private initialOffline: OfflineState = 'unknown'
  private newTabOffline: OfflineState = 'unknown'

  reset(keepDefault = false): void {
    this.pages = new WeakMap()
    this.firstTarget = undefined
    this.newTabOffline = keepDefault && this.newTabOffline
    this.initialOffline = this.newTabOffline
  }

  observeTab(tab: AgentBrowserTab): void {
    if (!tab.targetId) {
      return
    }
    // The helper reuses its first tab ID on restart, even if the original tab has closed.
    if (this.firstTarget?.tabId === tab.tabId && this.firstTarget.targetId !== tab.targetId) {
      // Lost launch metadata leaves a fresh browser and a settings relaunch indistinguishable.
      this.newTabOffline &&= 'unknown'
      this.reset(true)
    }
    this.firstTarget ??= { tabId: tab.tabId, targetId: tab.targetId }
  }

  mode(page: ExternalChromiumPageRecord): OfflineState {
    return this.pages.get(page) ?? this.initialOffline
  }

  inheritForNewPage(page: ExternalChromiumPageRecord): void {
    this.recordChange(page, this.newTabOffline)
  }

  recordChange(page: ExternalChromiumPageRecord, mode: OfflineState, toggled = false): void {
    const previous = this.mode(page)
    this.pages.set(page, mode)
    // agent-browser applies the last explicit setting to newly created tabs too.
    this.newTabOffline = mode
    if (toggled && mode !== 'unknown' && (previous === 'unknown' || previous === mode)) {
      throw new BrowserError(
        'browser_error',
        `The browser restarted during the toggle. Offline mode is now ${mode ? 'on' : 'off'}. ` +
          'Use orca set offline --state on or --state off to set it explicitly.'
      )
    }
  }
}
