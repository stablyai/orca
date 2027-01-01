import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { readCreatedWorkspaceLaunch } from '../../../agent-launch/agent-launch-created-workspace'
import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import { withRuntimeBrowserEngineSessionTabsPass } from '../../browser/installation/runtime-browser-commands-factory'
import type { ClientSessionTabSelectionStore } from '../../client/navigation/client-session-tab-selection'
import { holdAgentSessionInventory } from '../inventory/structured-agent-session-inventory-hold'
import type { SessionTabsInventoryPublication } from '../inventory/session-tabs-inventory-publication'
import type { ClientReadRuns } from '../person/client-read-runs'
import { withoutUnseenChats } from '../person/member-tab-list'
import type { ViewedHomeRow } from '../person/viewed-home-row'
import type { ClientTabListReads } from '../person/client-tab-list-reads'
import type { HeadlessTabHydration } from '../restoration/headless-tab-hydration'
import type { PairedRendererTerminals } from '../restoration/paired-renderer-terminals'
import type { AgentSenderFrames } from './agent-sender-frames'
import type { HeldTabLists } from './held-tab-lists'
import type { SessionTabLists, SessionTabListsDeps } from './session-tab-lists-contract'
import type { SessionTabProjection } from './session-tab-projection'
import type { SessionTabsPublication } from './session-tabs-publication'

type FrameOptions = Parameters<SessionTabLists['getMobileSessionTabsForWorktree']>[2]

type FrameSources = {
  readonly lists: HeldTabLists
  readonly projection: SessionTabProjection
  readonly publication: SessionTabsPublication
  readonly inventory: SessionTabsInventoryPublication
  readonly senderFrames: AgentSenderFrames
  readonly selections: ClientSessionTabSelectionStore
  readonly hostedPages: ClientHostedPageReconciliationWindow
  readonly clientTabLists: ClientTabListReads
  readonly readRuns: ClientReadRuns
  readonly viewedHome: ViewedHomeRow
}

/** One workspace's tab list as one client sees it. */
export class WorkspaceTabFrames {
  constructor(
    private readonly deps: Pick<
      SessionTabListsDeps,
      'window' | 'host' | 'agents' | 'browser' | 'chats'
    >,
    private readonly sources: FrameSources
  ) {}

  async read(
    worktreeId: string,
    clientNavigationId?: string,
    options?: FrameOptions
  ): Promise<RuntimeMobileSessionTabsResult> {
    const build = () => this.build(worktreeId, clientNavigationId, options)
    return options?.includeAgentSenders !== false
      ? this.deps.agents.agentProjections.senders.withPreparedPublication(build)
      : build()
  }

  /** Recompute this client's reconciliation holds and selection, setting and clearing flags so earlier frames or other clients cannot leak authority. */
  projectForClient(
    frame: RuntimeMobileSessionTabsResult,
    clientNavigationId?: string
  ): RuntimeMobileSessionTabsResult {
    return this.sources.selections.project(
      this.withHolds(frame, clientNavigationId),
      clientNavigationId
    )
  }

  /** Leaves out the chats a Member may not see, adds the runs this client only reads and the Home of the person it views, and marks rows it must not drop yet, since main cannot vouch for what is missing. */
  withHolds(
    frame: RuntimeMobileSessionTabsResult,
    clientNavigationId?: string
  ): RuntimeMobileSessionTabsResult {
    const held = this.sources.hostedPages.holdFor(
      withoutUnseenChats(this.deps.host.service, frame, clientNavigationId),
      clientNavigationId,
      Date.now()
    )
    return holdAgentSessionInventory(
      this.sources.viewedHome.withRow(
        this.sources.readRuns.withRows(held, clientNavigationId),
        clientNavigationId
      ),
      this.deps.chats().structuredSessionStartup.inventoryUnverifiable
    )
  }

  private build(
    worktreeId: string,
    clientNavigationId: string | undefined,
    options: FrameOptions
  ): RuntimeMobileSessionTabsResult {
    const ownFrame = this.sources.clientTabLists.ownFrame(
      worktreeId,
      clientNavigationId,
      options?.includeAgentSenders,
      true
    )
    if (ownFrame) {
      return ownFrame
    }
    // A new subscriber's initial frame already includes the latest browser metadata.
    this.deps.browser.publishPendingBrowserMetadata(worktreeId)
    const frame = this.projectForClient(
      this.heldFrame(worktreeId, options?.includeAgentSenders),
      clientNavigationId
    )
    const launch = options?.includeInitialSurfaceLaunch
      ? readCreatedWorkspaceLaunch(this.deps.host.key, worktreeId)
      : undefined
    return launch ? { ...frame, initialSurfaceLaunch: launch } : frame
  }

  private heldFrame(worktreeId: string, includeSenders?: boolean): RuntimeMobileSessionTabsResult {
    const { lists, projection, senderFrames } = this.sources
    const snapshot = lists.byWorkspace.get(worktreeId)
    if (!snapshot) {
      return this.emptyFrame(worktreeId, includeSenders)
    }
    const frame = projection.toResult(snapshot)
    return includeSenders === false ? frame : senderFrames.withSenders(frame)
  }

  private emptyFrame(worktreeId: string, includeSenders?: boolean): RuntimeMobileSessionTabsResult {
    const { inventory, publication, senderFrames } = this.sources
    const { window } = this.deps
    // A windowless desktop has no publisher coming, so its hydrated absence is the answer.
    const publishedEpoch =
      inventory.getAuthoritativeEpoch() ??
      (window.authoritativeWindowId === null ? window.rendererGraphEpoch : null)
    if (publishedEpoch === null) {
      publication.publishEmptyOnceListed(worktreeId)
    }
    return senderFrames.emptyFrame(worktreeId, publishedEpoch, includeSenders)
  }
}

type ListingSteps = {
  readonly frames: WorkspaceTabFrames
  readonly pairedTerminals: PairedRendererTerminals
  refreshPtyRecords: SessionTabLists['refreshMobileSessionPtyRecords']
  hydrate: HeadlessTabHydration['hydrate']
}

/** Reads a workspace's tab list after bringing its saved tabs and terminal records up to date. */
export class WorkspaceTabListing {
  constructor(
    private readonly deps: Pick<SessionTabListsDeps, 'catalog'>,
    private readonly steps: ListingSteps
  ) {}

  async list(
    selector: string,
    clientNavigationId?: string,
    options?: FrameOptions
  ): Promise<RuntimeMobileSessionTabsResult> {
    const { catalog } = this.deps
    const { frames, pairedTerminals, refreshPtyRecords } = this.steps
    const explicitId = catalog.getExplicitSessionWorktreeIdSelector(selector)
    if (explicitId) {
      this.hydrateBothOwners(explicitId)
      await refreshPtyRecords(explicitId)
      // Refresh may find surviving PTYs under the host's original path spelling.
      const listedId = catalog.getExplicitSessionWorktreeIdSelector(selector) ?? explicitId
      pairedTerminals.restoreLive(listedId)
      return await frames.read(listedId, clientNavigationId, options)
    }
    const { id } = await catalog.resolveWorkspaceSelector(selector)
    this.hydrateBothOwners(id)
    await refreshPtyRecords()
    pairedTerminals.restoreLive(id)
    return await frames.read(id, clientNavigationId, options)
  }

  // The first pass brings back what the runtime runs beside an attached window's own tabs.
  private hydrateBothOwners(worktreeId: string): void {
    const { hydrate } = this.steps
    withRuntimeBrowserEngineSessionTabsPass(() => {
      hydrate(worktreeId, { allowAttachedWindow: true, onlyRuntimeOwnedTerminals: true })
      hydrate(worktreeId)
    })
  }
}
