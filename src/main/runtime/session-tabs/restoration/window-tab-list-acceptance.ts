import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AcceptedRendererMobileSnapshot } from '../../construction/runtime-session-state-types'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import type { SessionTabListsDeps } from '../publication/session-tab-lists-contract'
import {
  buildAcceptedRendererMobileSnapshot,
  createPublishedSnapshotLookup,
  isAcceptedSnapshotOwnedByOtherLiveWindow
} from './mobile-session-sync-tracker'

/** Who sent the lists being installed, and what the sender published before main composed its graph. */
export type TabListPublisher = {
  readonly publisherWindowId: number | null
  readonly rendererGeneration: string | null | undefined
  readonly publishedSnapshots: RuntimeMobileSessionTabsPublication[] | undefined
  /** Hears of a list before the window that resolves its titles changes. */
  readonly onTitleAuthorityMutated: ((worktreeId: string) => void) | undefined
}

/** Records which revision of each list main took from which window, as one window's lists go in. */
export class WindowTabListAcceptance {
  private readonly publishedSnapshotOf: (
    worktreeId: string
  ) => RuntimeMobileSessionTabsPublication | undefined

  constructor(
    private readonly window: SessionTabListsDeps['window'],
    private readonly accepted: Map<string, AcceptedRendererMobileSnapshot>,
    private readonly publisher: TabListPublisher
  ) {
    this.publishedSnapshotOf = createPublishedSnapshotLookup(publisher.publishedSnapshots)
  }

  accept(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    fenced: RuntimeMobileSessionTabsSnapshot
  ): void {
    const { publisherWindowId, rendererGeneration, onTitleAuthorityMutated } = this.publisher
    onTitleAuthorityMutated?.(snapshot.worktree)
    this.accepted.set(
      snapshot.worktree,
      buildAcceptedRendererMobileSnapshot({
        publisherWindowId,
        rendererGeneration,
        snapshot,
        fencedTabCount: fenced.tabs.length,
        fencedTabIdentityKeys: new Set(
          fenced.tabs.flatMap((tab) => getMobileSessionSnapshotTabIdentityKeys(tab))
        ),
        publishedSnapshot: this.publishedSnapshotOf(snapshot.worktree)
      })
    )
  }

  forget(worktreeId: string): void {
    this.publisher.onTitleAuthorityMutated?.(worktreeId)
    this.accepted.delete(worktreeId)
  }

  isOwnedByOtherLiveWindow(worktreeId: string): boolean {
    const { publishers } = this.window.graphAuthority
    return isAcceptedSnapshotOwnedByOtherLiveWindow(
      this.accepted,
      worktreeId,
      this.publisher.publisherWindowId,
      (id) => (publishers.get(id)?.status ?? 'unavailable') !== 'unavailable'
    )
  }
}
