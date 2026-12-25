import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AcceptedRendererMobileSnapshot } from './mobile-session-sync-tracker'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { isServerPopupSessionTab } from '../../session-lifecycle/projection/server-popup-browser-tabs'
import { windowOwns } from '../person/person-workspace-target'
import { isHeadlessBuiltPublication } from '../publication/mobile-session-snapshot-equality'
import { basePublicationEpoch } from './mobile-session-publication-epoch'

export type MobileBrowserTabOwnershipHost = {
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  getAcceptedRendererSnapshot(worktreeId: string): AcceptedRendererMobileSnapshot | undefined
  hasAuthoritativeWindow(): boolean
}

/** Whether a published browser tab is the window's or this host's own. */
export class MobileBrowserTabOwnership {
  constructor(private readonly host: MobileBrowserTabOwnershipHost) {}

  acceptedRendererTabKeys(snapshot: RuntimeMobileSessionTabsSnapshot): ReadonlySet<string> | null {
    const baseEpoch = basePublicationEpoch(snapshot.publicationEpoch)
    const accepted = this.host.getAcceptedRendererSnapshot(snapshot.worktree)
    return accepted?.publicationEpoch === baseEpoch ? accepted.rendererTabIdentityKeys : null
  }

  isHeadlessOwned(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean {
    if (isHeadlessBuiltPublication(snapshot.publicationEpoch)) {
      return true
    }
    const rendererTabIdentityKeys = this.acceptedRendererTabKeys(snapshot)
    if (rendererTabIdentityKeys) {
      return !getMobileSessionSnapshotTabIdentityKeys(tab).some((id) =>
        rendererTabIdentityKeys.has(id)
      )
    }
    return false
  }

  isRendererOwned(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean {
    // A closed window's webviews are gone, so its rows need live pages like any other.
    if (
      tab.placement?.kind === 'client' ||
      isServerPopupSessionTab(tab) ||
      !windowOwns(snapshot.worktree) ||
      !this.host.hasAuthoritativeWindow()
    ) {
      return false
    }
    return !this.isHeadlessOwned(snapshot, tab)
  }

  rendererOwnedPageIds(worktreeId: string): Set<string> {
    const snapshot = this.host.getSnapshot(worktreeId)
    return new Set(
      snapshot?.tabs.flatMap((tab) =>
        tab.type === 'browser' && tab.browserPageId && this.isRendererOwned(snapshot, tab)
          ? [tab.browserPageId]
          : []
      )
    )
  }
}
