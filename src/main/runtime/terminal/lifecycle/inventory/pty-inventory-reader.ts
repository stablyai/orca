import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { exitingPtyIdsOf } from '../../adoption/unshown-live-terminal-placement'
import { noteLocalTerminalInventoryAnswered } from '../../../workspaces/removal/active-workspace-liveness-binding'
import { buildControllerTerminalIdentities } from '../build-controller-terminal-identities'
import type { PtyControllerListings } from '../pty-controller-listings'
import type { PtyHost, PtyHostDeps } from '../pty-host-contract'
import type { PtyControllerInventory } from '../runtime-pty-controller-contract'
import { AbsentPtySettlement } from './absent-pty-settlement'
import { LiveSessionFiling } from './live-session-filing'
import { PtyCensus, type PtyInventoryRequest } from './pty-census'

/** Asks the hosts which terminals run and brings the records in line with the answer. */
export class PtyInventoryReader {
  constructor(
    private readonly deps: PtyHostDeps,
    private readonly ptyHost: Pick<
      PtyHost,
      'ptyController' | 'ptyLiveness' | 'mainDaemonAttachments'
    >,
    private readonly listings: PtyControllerListings
  ) {}

  async read(request: PtyInventoryRequest): Promise<PtyControllerInventory | null> {
    const floating = this.readFloatingWorkspace(request)
    if (floating) {
      return floating
    }
    const observationWhenAsked = this.ptyHost.ptyLiveness.observationSequence
    const listing = await this.listings.list(
      request.targetWorktreeId !== null,
      request.deadline,
      request.connectionId,
      request.options
    )
    if (!listing) {
      return null
    }
    if (listing.stale) {
      return this.retryStale(request)
    }
    const sessions = listing.processes
    const { controllerIdentityByPtyId } = buildControllerTerminalIdentities(sessions)
    const census = new PtyCensus(listing, request, observationWhenAsked)
    const filing = new LiveSessionFiling(this.deps, this.ptyHost, census, controllerIdentityByPtyId)
    for (const session of sessions) {
      filing.file(session)
    }
    new AbsentPtySettlement(this.deps, this.ptyHost, census).settleAll()
    // Why: runs after the hasPty rescue so a still-addressable pane keeps its receipt.
    this.deps.orchestration.retireAuthorityAbsentFromInventory({
      queriedHostIds: census.queriedHostIds,
      allLivePtyIds: census.allLivePtyIds,
      connectionId: request.connectionId
    })
    this.deps.pruning().pruneDisconnectedPtyRecords()
    this.deps.records.followExportedPaneKeys()
    if (census.queriedHostIds.has(LOCAL_EXECUTION_HOST_ID)) {
      noteLocalTerminalInventoryAnswered()
    }
    return {
      livePtyIds: census.livePtyIds,
      allLivePtyIds: census.allLivePtyIds,
      terminalIdentityByPtyId: controllerIdentityByPtyId,
      queriedHostIds: census.queriedHostIds,
      // Main places live terminals itself and must skip ones being killed.
      exitingPtyIds: exitingPtyIdsOf(sessions)
    }
  }

  private readFloatingWorkspace({
    targetWorktreeId
  }: PtyInventoryRequest): PtyControllerInventory | null {
    const livePtyIds =
      targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID
        ? this.deps.registry().refreshFloatingWorkspacePtyLiveness()
        : null
    return (
      livePtyIds && {
        livePtyIds,
        allLivePtyIds: livePtyIds,
        terminalIdentityByPtyId: new Map(),
        queriedHostIds: new Set([LOCAL_EXECUTION_HOST_ID])
      }
    )
  }

  // Workspaces slept together outdate each other's listings with every exit: use the caller's whole time.
  private retryStale({
    resolvedWorktrees,
    targetWorktreeId,
    deadline,
    connectionId,
    isStaleRetry,
    options
  }: PtyInventoryRequest): Promise<PtyControllerInventory | null> | null {
    const mayRetry = targetWorktreeId !== null && (deadline ? Date.now() < deadline : !isStaleRetry)
    return mayRetry
      ? this.deps
          .registry()
          .refreshRecordsWithInventory(
            resolvedWorktrees,
            targetWorktreeId,
            deadline,
            connectionId,
            true,
            options
          )
      : null
  }
}
