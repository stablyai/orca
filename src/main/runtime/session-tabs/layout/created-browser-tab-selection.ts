import type { RuntimeBrowserClientPage } from '../../browser/client-pages/runtime-browser-client-page'
import type { SavedHeadlessTabs } from './saved-headless-tabs'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { BrowserSessionTabSelectionOptions } from '../../browser/tabs/browser-tab-create-publication'
import { resolveHeadlessBrowserActivationHydration } from '../../session-lifecycle/projection/server-popup-browser-tabs'
import { hasRuntimeBrowserEngineSessionTab } from '../../browser/installation/runtime-browser-commands-factory'
import { applyBrowserSessionTabSelection } from '../../browser/tabs/browser-session-tab-selection-snapshot'
import { windowOwns } from '../person/person-workspace-target'

export type CreatedBrowserTabSelectionHost = {
  getClientPage(pageId: string): RuntimeBrowserClientPage | undefined
  hasOffscreenBrowser(): boolean
  isListedPopup(pageId: string): boolean
  hydrateRows(
    worktreeId: string,
    options: Exclude<ReturnType<typeof resolveHeadlessBrowserActivationHydration>, false>
  ): void
  getRows(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeRows(worktreeId: string, rows: RuntimeMobileSessionTabsSnapshot): void
  saveGroups: SavedHeadlessTabs['setGroups']
  emit(rows: RuntimeMobileSessionTabsSnapshot): void
  selectForCaller(
    worktreeId: string,
    tabId: string,
    caller: NonNullable<BrowserSessionTabSelectionOptions['caller']>
  ): Promise<void>
}

/** Makes a page main's own browser just opened the active tab, for the host and whoever asked for it. */
export class CreatedBrowserTabSelection {
  constructor(private readonly host: CreatedBrowserTabSelectionHost) {}

  async select(
    worktreeId: string | undefined,
    browserPageId: string,
    options: BrowserSessionTabSelectionOptions
  ): Promise<void> {
    if (!worktreeId) {
      return
    }
    // Client-placed pages use the registry, not offscreen backing. A teammate's page is picked in
    // their own workspace, never the host's.
    const clientPage = this.host.getClientPage(browserPageId)
    const hydrate = resolveHeadlessBrowserActivationHydration(
      clientPage ? windowOwns(clientPage.workspaceId) : null,
      this.host.hasOffscreenBrowser() ||
        hasRuntimeBrowserEngineSessionTab(worktreeId, browserPageId),
      this.host.isListedPopup(browserPageId),
      (this.host.getRows(worktreeId)?.tabs.length ?? 0) > 0
    )
    if (hydrate === false) {
      return
    }
    // Hydrate first so the freshly created browser tab is present in the snapshot.
    this.host.hydrateRows(worktreeId, hydrate)
    const snapshot = this.host.getRows(worktreeId)
    const tab = snapshot?.tabs.find(
      (candidate): candidate is RuntimeMobileSessionBrowserTab =>
        candidate.type === 'browser' && candidate.browserPageId === browserPageId
    )
    if (!snapshot || !tab) {
      return
    }
    const selection = applyBrowserSessionTabSelection({
      snapshot,
      tabId: tab.id,
      ...(options.targetGroupId !== undefined ? { targetGroupId: options.targetGroupId } : {}),
      focusesHost: options.focusesHost
    })
    this.host.storeRows(worktreeId, selection.snapshot)
    // Persist browser groups or later rebuilds coalesce them left.
    if (selection.placedInTargetGroup && selection.snapshot.tabGroupLayout) {
      this.host.saveGroups(worktreeId, selection.groups, selection.snapshot.tabGroupLayout)
    }
    this.host.emit(selection.snapshot)
    if (options.caller) {
      // Keep shared selection; only the asked-for audience selects the new tab. Unfocused creates lack a caller.
      await this.host.selectForCaller(worktreeId, tab.id, options.caller)
    }
  }
}
