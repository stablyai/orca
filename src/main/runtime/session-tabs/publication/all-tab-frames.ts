import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AcceptedRendererMobileSnapshot } from '../../construction/runtime-session-state-types'
import type { ClientTabListReads } from '../person/client-tab-list-reads'
import type { AgentSenderFrames } from './agent-sender-frames'
import type { HeldTabLists } from './held-tab-lists'
import { listedBrowserTabsByPageId } from './listed-browser-tabs'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import type { SessionTabListsDeps } from './session-tab-lists-contract'
import type { SessionTabProjection } from './session-tab-projection'
import {
  collectRuntimeSessionTabsFrames,
  SessionTabsInventoryFrameCoalescer,
  type RuntimeSessionTabsFrameCollectorHost
} from './session-tabs-inventory-frame-coalescer'
import type { SessionTabsPublication } from './session-tabs-publication'

type FrameSources = {
  readonly lists: HeldTabLists
  readonly acceptedWindowSnapshots: ReadonlyMap<string, AcceptedRendererMobileSnapshot>
  readonly projection: SessionTabProjection
  readonly publication: SessionTabsPublication
  readonly senderFrames: AgentSenderFrames
  readonly clientTabLists: ClientTabListReads
}

/** Every workspace's tab list at once, for a client's first read of them all. */
export class AllTabFrames {
  private readonly coalescer = new SessionTabsInventoryFrameCoalescer()

  constructor(
    private readonly deps: Pick<
      SessionTabListsDeps,
      'mainSurfaces' | 'window' | 'host' | 'records' | 'ptyHost' | 'agents' | 'browser'
    >,
    private readonly sources: FrameSources
  ) {}

  async collect(
    readSnapshots: () => Iterable<RuntimeMobileSessionTabsSnapshot>,
    includeAgentSenders = true,
    clientNavigationId?: string,
    options?: { signal?: AbortSignal; redoOnChange?: boolean; coalesce?: boolean }
  ) {
    return await collectRuntimeSessionTabsFrames(
      this.coalescer,
      { ...this.recordReaders(), ...this.tabListReaders() },
      readSnapshots,
      includeAgentSenders,
      clientNavigationId,
      options
    )
  }

  private recordReaders() {
    const { mainSurfaces, window, host, records, ptyHost, agents } = this.deps
    return {
      readMainOwnedWorkspaces: () => mainSurfaces.started?.ownedWorkspaces() ?? null,
      readGraphStatus: () => window.graphStatus,
      readAuthoritativeWindowId: () => window.authoritativeWindowId,
      readRendererGeneration: () => window.graphAuthority.rendererGeneration,
      readStore: () => host.store,
      tabs: records.windowTabs,
      leaves: records.leaves,
      ptysById: records.ptysById,
      readRendererStatusState: (paneKey) => windowStatusReplicaPool(host.key).paneState(paneKey),
      getLeafKey: (tabId, leafId) => records.getLeafKey(tabId, leafId),
      readPtyAvailability: (ptyId) => ptyHost.ptyController?.getPtyAvailability?.(ptyId) ?? null,
      getUnpersistedTrackedTitleForPty: (ptyId) => records.terminalTitles.unpersisted(ptyId),
      getPtyTitleDisplayClear: (ptyId) => records.terminalTitles.displayClear(ptyId),
      readPaneAgentIdentity: (paneKey) => agents.readPaneAgentIdentity(paneKey),
      getAgentProviderSessionRowsForPaneFn: host.inputs.getAgentProviderSessionRowsForPane,
      getAgentProviderSessionSnapshotFn: host.inputs.getAgentProviderSessionSnapshot,
      publicPaneStatusFn: host.inputs.getPublicAgentStatusSnapshotForPane
    } satisfies Partial<RuntimeSessionTabsFrameCollectorHost>
  }

  private tabListReaders() {
    const { lists, acceptedWindowSnapshots, projection, publication, senderFrames } = this.sources
    return {
      mobileSessionTabsByWorktree: lists.byWorkspace,
      acceptedRendererMobileSnapshotByWorktree: acceptedWindowSnapshots,
      readChangeSequence: () => publication.currentSequence,
      frameCacheInputs: projection.frameCacheInputs(),
      getListedBrowserTabsByPageId: (list) => listedBrowserTabsByPageId(this.deps, list),
      getMobileSessionProjectionHost: () => projection.captureHost(),
      toMobileSessionTabsResult: (...rows) => projection.toResult(...rows),
      senders: senderFrames.senders,
      projectSessionTabsCensus: (...census) => this.sources.clientTabLists.projectCensus(...census),
      releaseAgentSenderHistoryIfUnobserved: () => senderFrames.releaseHistoryIfUnobserved()
    } satisfies Partial<RuntimeSessionTabsFrameCollectorHost>
  }
}
