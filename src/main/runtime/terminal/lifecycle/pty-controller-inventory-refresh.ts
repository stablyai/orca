import {
  isPersonWorkspaceKey,
  physicalWorkspaceOf
} from '../../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { OrcaRuntimeWithPtyControllerInventoryListing } from './pty-controller-inventory-listing'

import type * as PtyControllerContract from './runtime-pty-controller-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import {
  type ExecutionHostId,
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  type ResolvedWorktree,
  createIncrementalResolvedWorktreeLookup,
  findResolvedWorktreeIdForPath,
  inferWorktreeIdFromPtyId
} from '../../workspaces/catalog/runtime-worktree-path-identity'
import {
  indexPersistedPtySurfaceBindings,
  indexPersistedPtyWorktreeBindings,
  type PersistedPtyBindingIndexes
} from '../identity/runtime-worktree-binding-index'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { indexFloatingSnapshotPtyBindings } from './floating-snapshot-pty-bindings'
import { NO_OBSERVING_PROVIDER_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { buildControllerTerminalIdentities } from './orca-runtime-build-controller-terminal-identities'
import { retireOrchestrationAuthorityAbsentFromInventory } from '../../orchestration/terminal-authority/runtime-restored-orchestration-authority-sweep'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { exitingPtyIdsOf } from '../adoption/unshown-live-terminal-placement'
import { awaitReattachedTerminalPaint } from '../input/terminal-command-paint-record'

export abstract class OrcaRuntimeWithRefreshPtyWorktreeRecordsWithControllerInventory extends OrcaRuntimeWithPtyControllerInventoryListing {
  protected async refreshPtyWorktreeRecordsWithControllerInventory(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId: string | null = null,
    deadline?: number,
    connectionId?: string | null,
    retryStale = false,
    inventoryOptions?: PtyControllerContract.PtyInventoryRefreshOptions
  ): Promise<PtyControllerContract.PtyControllerInventory | null> {
    if (targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      const targetedLiveness = this.refreshFloatingWorkspacePtyLiveness()
      if (targetedLiveness !== null) {
        return {
          livePtyIds: targetedLiveness,
          allLivePtyIds: targetedLiveness,
          terminalIdentityByPtyId: new Map(),
          queriedHostIds: new Set([LOCAL_EXECUTION_HOST_ID])
        }
      }
    }
    const livenessObservationAtStart = this.ptyLivenessObservationSequence
    const listing = await this.listPtyControllerInventory(
      targetWorktreeId !== null,
      deadline,
      connectionId,
      inventoryOptions
    )
    if (!listing) {
      return null
    }
    if (listing.stale) {
      if (targetWorktreeId !== null && !retryStale) {
        return this.refreshPtyWorktreeRecordsWithControllerInventory(
          resolvedWorktrees,
          targetWorktreeId,
          deadline,
          connectionId,
          true,
          inventoryOptions
        )
      }
      return null
    }
    const sessions = listing.processes
    const queriedHostIds = new Set<ExecutionHostId>(listing.hostIds)
    if (connectionId === undefined) {
      for (const session of sessions) {
        const hostId = getPtyExecutionHost(session.id)
        if (hostId && hostId !== 'foreign' && parseExecutionHostId(hostId)?.kind === 'ssh') {
          queriedHostIds.add(hostId)
        }
      }
    }
    const { controllerIdentityByPtyId } = buildControllerTerminalIdentities(sessions)
    const findResolvedWorktree = createIncrementalResolvedWorktreeLookup(resolvedWorktrees)
    const persistedIndexesByHostId = new Map<string, PersistedPtyBindingIndexes>()
    const getPersistedIndexes = (hostId: string) => {
      const existing = persistedIndexesByHostId.get(hostId)
      if (existing) {
        return existing
      }
      const persistedSession = this.store?.getWorkspaceSession?.(hostId)
      const indexes = {
        worktreeIdByPtyId: indexPersistedPtyWorktreeBindings(persistedSession),
        surfaceByPtyId: indexPersistedPtySurfaceBindings(persistedSession)
      }
      persistedIndexesByHostId.set(hostId, indexes)
      return indexes
    }
    const floatingPtyBindings = indexFloatingSnapshotPtyBindings(
      this.mobileSessionTabsByWorktree.get(FLOATING_TERMINAL_WORKTREE_ID),
      (tab) => this.getMobileTerminalPaneKey(tab)
    )
    const allLivePtyIds = new Set(sessions.map((session) => session.id))
    const selectedLivePtyIds = new Set<string>()
    for (const session of sessions) {
      // The owning inventory positively observed this PTY, providing host evidence of life.
      this.markPtyLivenessLive(session.id, livenessObservationAtStart)
      const sessionConnectionId =
        parseAppSshPtyId(session.id)?.connectionId ??
        (typeof connectionId === 'string' ? connectionId : null)
      const inferredWorktreeId = inferWorktreeIdFromPtyId(session.id)
      const recordedPty = this.ptysById.get(session.id)
      // A teammate's terminal stays theirs, whatever its id or the daemon says (one minted in the
      // Home by an older build, one on an SSH Home): their lists' partition binds it, or it is
      // already filed under their workspace. Never re-filed into the owner's Home.
      const teammateIndexes = getPersistedIndexes(TEAMMATE_HOMES_SESSION_PARTITION)
      const teammateWorktreeId = [
        teammateIndexes.worktreeIdByPtyId.get(session.id),
        recordedPty?.worktreeId,
        inferredWorktreeId
      ].find(isPersonWorkspaceKey)
      const persistedIndexes = teammateWorktreeId
        ? teammateIndexes
        : getPersistedIndexes(getConnectionExecutionHostId(sessionConnectionId))
      const controllerIdentity = controllerIdentityByPtyId.get(session.id)
      const persistedWorktreeId = persistedIndexes.worktreeIdByPtyId.get(session.id)
      const providerWorktree = session.worktreeId
        ? findResolvedWorktree(session.worktreeId)
        : undefined
      const persistedWorktree = persistedWorktreeId
        ? findResolvedWorktree(persistedWorktreeId)
        : undefined
      // Floating workspaces do not resolve as worktrees; retain their sentinel instead of re-filing by cwd (#23428).
      const recordedFloating =
        persistedWorktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
        floatingPtyBindings.has(session.id) ||
        this.ptysById.get(session.id)?.worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      const hasMigrationEvidence = Boolean(
        session.worktreeId &&
        !providerWorktree &&
        persistedWorktree &&
        inferredWorktreeId &&
        worktreeIdsEqual(session.worktreeId, inferredWorktreeId)
      )
      // Explicit unresolved provider ownership wins unless the session id proves it predates a persisted rename.
      const boundWorktreeId = teammateWorktreeId
        ? teammateWorktreeId
        : providerWorktree
          ? providerWorktree.id
          : hasMigrationEvidence
            ? (persistedWorktree?.id ?? null)
            : (session.worktreeId ??
              persistedWorktree?.id ??
              // A binding outside a targeted list belongs to that sibling; cwd must not re-file it (#36716).
              persistedWorktreeId ??
              (recordedFloating ? FLOATING_TERMINAL_WORKTREE_ID : undefined) ??
              inferredWorktreeId ??
              (recordedPty && !recordedPty.worktreeInferredFromCwd
                ? recordedPty.worktreeId
                : undefined))
      const worktreeInferredFromCwd = boundWorktreeId === undefined
      const worktreeId = worktreeInferredFromCwd
        ? findResolvedWorktreeIdForPath(resolvedWorktrees, session.cwd, targetWorktreeId)
        : boundWorktreeId
      const persistedSurface = persistedIndexes.surfaceByPtyId.get(session.id)
      const restoresExactSurface =
        persistedSurface &&
        session.incarnationId &&
        persistedSurface.incarnationId === session.incarnationId &&
        !!worktreeId &&
        worktreeIdsEqual(persistedSurface.worktreeId, worktreeId)
      this.adoptControllerTerminalHandle(
        session.id,
        controllerIdentity?.handle ?? session.terminalHandle,
        controllerIdentity?.incarnationId ?? session.incarnationId,
        { exactRestoredSurface: Boolean(restoresExactSurface && controllerIdentity) }
      )
      // A targeted refresh of a Home takes the terminals filed under its teammates' workspaces too.
      const inTarget =
        !targetWorktreeId ||
        (!!worktreeId && worktreeIdsEqual(physicalWorkspaceOf(worktreeId), targetWorktreeId))
      if (inTarget) {
        selectedLivePtyIds.add(session.id)
      }
      if (!inTarget) {
        const receipt = this.restoredOrchestrationAuthorityByPtyId.get(session.id)
        if (receipt && worktreeIdsEqual(receipt.worktreeId, targetWorktreeId)) {
          this.restoredOrchestrationAuthorityByPtyId.delete(session.id)
        }
        continue
      }
      this.restoredOrchestrationAuthorityByPtyId.delete(session.id)
      if (worktreeId) {
        const pty = this.recordPtyWorktree(session.id, worktreeId, {
          connected: true,
          ...(session.incarnationId ? { incarnationId: session.incarnationId } : {}),
          agentSessionOwners: session.incarnationId ? (session.agentSessionOwners ?? []) : [],
          spawnPaneKey: session.paneKey ?? null,
          ...(worktreeInferredFromCwd ? { worktreeInferredFromCwd: true } : {}),
          ...(session.wslDistro !== undefined
            ? { isWsl: Boolean(session.wslDistro), wslDistro: session.wslDistro }
            : {}),
          ...(restoresExactSurface
            ? { tabId: persistedSurface.tabId, paneKey: persistedSurface.paneKey }
            : {})
        })
        if (restoresExactSurface && controllerIdentity) {
          this.rememberRestoredOrchestrationAuthority(
            pty,
            controllerIdentity.handle,
            controllerIdentity.incarnationId
          )
        } else {
          this.restoredOrchestrationAuthorityByPtyId.delete(session.id)
        }
        if (pty.lastOutputAt === null) {
          // Why at discovery: a wait can start before a surviving session's attach runs.
          awaitReattachedTerminalPaint(pty, Date.now(), false)
        }
        // Why even after output: attach can arm the fence and see output before this inventory lands.
        pty.adoptedRootProcess = session.rootProcessId
          ? { incarnationId: pty.incarnationId, pid: session.rootProcessId }
          : null
        pty.controllerTitle = session.title?.trim() || null
        this.mainDaemonAttachments.reconcile(session.id)
      }
      // Do not serialize relay probes or let one throw abort inventory cleanup.
      if (inventoryOptions?.refreshForegroundAgents !== false) {
        this.refreshPtyForegroundAgent(session.id)
      }
    }
    for (const pty of this.ptysById.values()) {
      if (connectionId !== undefined && pty.connectionId !== connectionId) {
        continue
      }
      const encodedHostId = getPtyExecutionHost(pty.ptyId)
      const ptyHostId =
        encodedHostId === 'foreign'
          ? null
          : (encodedHostId ?? getConnectionExecutionHostId(pty.connectionId))
      if (!ptyHostId) {
        continue
      }
      // An inventory can prove absence only for hosts that actually answered.
      if (!queriedHostIds.has(ptyHostId)) {
        if (this.isSshOwnedPtyId(pty.ptyId) && this.ptyController?.hasPty?.(pty.ptyId) == null) {
          this.markPtyLivenessUnverifiable(pty.ptyId, NO_OBSERVING_PROVIDER_REASON)
        }
        continue
      }
      if (
        !allLivePtyIds.has(pty.ptyId) &&
        (this.mainDecidesLiveness(pty.worktreeId) || !this.leafExistsForPty(pty.ptyId))
      ) {
        const currentVerdict = this.ptyLivenessVerdictByPtyId.get(pty.ptyId)
        if (
          currentVerdict &&
          currentVerdict.observedAt > livenessObservationAtStart &&
          currentVerdict.verdict.status === 'unverifiable'
        ) {
          this.setPtyConnected(pty, false)
          continue
        }
        const observed = this.ptyController?.hasPty?.(pty.ptyId)
        if (observed === true) {
          // Why: an SSH spawn can become addressable before an overlapping relay list includes it.
          allLivePtyIds.add(pty.ptyId)
          if (
            !targetWorktreeId ||
            worktreeIdsEqual(physicalWorkspaceOf(pty.worktreeId), targetWorktreeId)
          ) {
            selectedLivePtyIds.add(pty.ptyId)
          }
          this.setPtyConnected(pty, true)
          this.markPtyLivenessLive(pty.ptyId, livenessObservationAtStart)
          continue
        }
        this.setPtyConnected(pty, false)
        pty.agentSessionOwners = []
        // Registered-provider inventory omits dropped relays: false means observed absence, null means no provider answered.
        if (observed === false) {
          // A restarted relay can omit surviving shells; its session map cannot prove exit.
          this.forgetPtyLivenessVerdict(pty.ptyId)
        } else if (observed === null && this.isSshOwnedPtyId(pty.ptyId)) {
          this.markPtyLivenessUnverifiable(pty.ptyId, NO_OBSERVING_PROVIDER_REASON)
        }
      }
    }
    // Why: runs after the hasPty rescue so a still-addressable pane keeps its receipt.
    retireOrchestrationAuthorityAbsentFromInventory(this.restoredOrchestrationAuthorityByPtyId, {
      queriedHostIds,
      allLivePtyIds,
      connectionId
    })
    this.pruneDisconnectedPtyRecords()
    this.followExportedPaneKeys()
    return {
      livePtyIds: targetWorktreeId ? selectedLivePtyIds : allLivePtyIds,
      allLivePtyIds,
      terminalIdentityByPtyId: controllerIdentityByPtyId,
      queriedHostIds,
      // Switch point: main places live terminals itself and must skip ones being killed.
      ...(ORCA_LAYOUT_OWNER_IS_MAIN ? { exitingPtyIds: exitingPtyIdsOf(sessions) } : {})
    }
  }
}
