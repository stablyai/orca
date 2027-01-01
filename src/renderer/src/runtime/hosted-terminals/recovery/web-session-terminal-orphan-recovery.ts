import type { TerminalOrphanRecoveryOptions } from './web-session-terminal-orphan-recovery-options'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { callRuntimeEnvironmentWithRevision } from '../../rpc/calls/runtime-rpc-environment-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { getSessionTabsRuntimeIdFromResponse } from '../../web-session-tabs-sync/tracking/publisher-identity-fences'
import {
  cacheRetainedSurfaces,
  claimSurfaces,
  isAdoptionResult,
  isRpcResponse,
  isStableAdoptionFailure,
  mergeAdoptionResponse,
  mergeFailedAdoption,
  readClientSessionSnapshotAfterAdoption,
  retainedSharesClaimedTab,
  type TerminalOrphanRecoveryCall
} from './adoption/web-session-terminal-orphan-recovery-adoption'
import {
  buildTopologyCandidates,
  prepareTerminalOrphanRecovery,
  mergeRetainedTerminalSurfaces,
  captureTerminalRecoveryTopologyToken,
  type AnyRecoverySurface,
  type TerminalOrphanRecoveryState
} from './surfaces/web-session-terminal-orphan-recovery-surface'
import {
  isRemovedSnapshot,
  isValidReadySurface,
  surfaceKey,
  terminalRowsBySurface
} from './surfaces/web-session-terminal-orphan-recovery-surface-index'
import { resolveTerminalOrphanInventory } from './inventory/web-session-terminal-orphan-recovery-inventory'
import { suppressCancelledStructuredSessionTabs } from '../../native-chat/tab-retirement/structured-agent-session-tab-retirement'
import { resolvePersistedTerminalSurfaces } from './panes/web-session-terminal-orphan-recovery-pane'
import {
  canSnapshotClearUnboundAbsences,
  classifyHostClosedTabSupport,
  clearUnboundAbsenceRecheckStateForWorktree,
  noteHostIssuedPaneHandles,
  recordPendingUnboundAbsenceRecheck
} from './panes/web-session-unbound-absence-recheck'
import { clearSurfaceInventoryAbsence } from './evidence/web-session-terminal-orphan-recovery-cache'
import {
  enqueueLatestTerminalRecovery,
  supersedeTerminalRecovery
} from './scheduling/web-session-terminal-orphan-recovery-queue'
import { runInTerminalRecoveryRpcLane } from './scheduling/web-session-terminal-orphan-recovery-rpc-lane'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { buildWebTerminalOrphanTopologyProposal } from './surfaces/web-session-terminal-orphan-topology'
import { mergeRetainedTerminalRetirementProofs } from './evidence/web-session-terminal-retirement-proof-ledger'

function recoveryKey(
  environmentId: string,
  worktreeId: string,
  expectedEnvironmentPairingRevision: number | undefined
): string {
  return `${environmentId}\0${expectedEnvironmentPairingRevision ?? 'unknown'}\0${worktreeId}`
}

async function recoverTerminalOrphans(
  state: TerminalOrphanRecoveryState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  call: TerminalOrphanRecoveryCall,
  expectedEnvironmentPairingRevision: number | undefined,
  expectedRuntimeId: string | undefined,
  isCurrent: () => boolean,
  getCurrentState: (() => TerminalOrphanRecoveryState) | undefined
): Promise<RuntimeMobileSessionTabsResult | null> {
  const recoveryState = getCurrentState?.() ?? state
  const topologyToken = captureTerminalRecoveryTopologyToken(recoveryState, snapshot.worktree)
  const localTopologyIsCurrent = (): boolean =>
    !getCurrentState ||
    captureTerminalRecoveryTopologyToken(getCurrentState(), snapshot.worktree) === topologyToken
  const isRecoveryCurrent = (): boolean => isCurrent() && localTopologyIsCurrent()
  const prepared = prepareTerminalOrphanRecovery(recoveryState, snapshot, environmentId)
  if (
    prepared.candidates.length === 0 &&
    prepared.unresolved.length === 0 &&
    prepared.retained.length === 0
  ) {
    return snapshot
  }
  const paneResolution = await resolvePersistedTerminalSurfaces({
    surfaces: prepared.unresolved,
    snapshot,
    environmentId,
    call,
    expectedEnvironmentPairingRevision,
    expectedRuntimeId,
    isCurrent
  })
  if (!paneResolution || !isRecoveryCurrent()) {
    return null
  }
  const withRecheck = (result: RuntimeMobileSessionTabsResult): RuntimeMobileSessionTabsResult => {
    if (paneResolution.firstNotFoundAbsences.length > 0 && paneResolution.delayedRecheckRuntimeId) {
      recordPendingUnboundAbsenceRecheck(result, {
        environmentId,
        runtimeId: paneResolution.delayedRecheckRuntimeId,
        pairingRevision: expectedEnvironmentPairingRevision,
        snapshot,
        surfaces: paneResolution.firstNotFoundAbsences
      })
    }
    return result
  }
  const candidates = [...prepared.candidates, ...paneResolution.resolved]
  const unresolved = paneResolution.unresolved
  const retainedSurfaces: AnyRecoverySurface[] = [...prepared.retained, ...unresolved]
  if (candidates.length === 0) {
    return withRecheck(mergeRetainedTerminalSurfaces(snapshot, retainedSurfaces))
  }
  const inventory = await resolveTerminalOrphanInventory({
    candidates,
    snapshot,
    environmentId,
    call,
    expectedEnvironmentPairingRevision,
    expectedRuntimeId,
    isCurrent
  })
  if (!inventory || !isRecoveryCurrent()) {
    return null
  }
  const { retained, removed, claims } = inventory
  retainedSurfaces.push(...retained)
  if (claims.length === 0) {
    return withRecheck(mergeRetainedTerminalSurfaces(snapshot, retainedSurfaces, removed))
  }

  const localActiveTabId = recoveryState.activeTabIdByWorktree[snapshot.worktree]
  const activeTabId =
    localActiveTabId && isWebTerminalSurfaceTabId(localActiveTabId)
      ? toHostSessionTabId(localActiveTabId)
      : undefined
  const activeGroupId = recoveryState.activeGroupIdByWorktree[snapshot.worktree] ?? undefined
  const topology = !retainedSharesClaimedTab(retainedSurfaces, claims)
    ? buildWebTerminalOrphanTopologyProposal(
        recoveryState,
        snapshot.worktree,
        buildTopologyCandidates(candidates, claims),
        claims
      )
    : undefined
  const claimedSurfaces = claimSurfaces(candidates, claims)
  const retainAfterAdoptionFailure = (cache: boolean): RuntimeMobileSessionTabsResult => {
    if (cache) {
      cacheRetainedSurfaces(
        environmentId,
        snapshot,
        claimedSurfaces,
        expectedEnvironmentPairingRevision
      )
    }
    return withRecheck(mergeFailedAdoption(snapshot, candidates, retainedSurfaces, claims, removed))
  }
  let adoptionResponse: unknown = undefined
  let adoptionThrew = false
  let thrownAdoptionError: unknown
  try {
    if (!localTopologyIsCurrent()) {
      return null
    }
    adoptionResponse = await runInTerminalRecoveryRpcLane(isCurrent, () =>
      call({
        selector: environmentId,
        method: 'terminal.adoptOrphans',
        params: {
          worktree: toRuntimeWorktreeSelector(snapshot.worktree),
          expectedTopologyRevision: inventory.topologyRevision,
          claims,
          ...(activeTabId ? { activeTabId } : {}),
          ...(activeGroupId ? { activeGroupId } : {}),
          ...(topology ? { topology } : {})
        },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision
      })
    )
  } catch (error) {
    adoptionThrew = true
    thrownAdoptionError = error
  }
  if (!isCurrent()) {
    return null
  }
  // Adoption mutates host ownership; discard replies if local pane topology moved/disappeared during RPC.
  if (!localTopologyIsCurrent()) {
    return null
  }
  // Lane pressure/supersession is transient; caching inventory retain would suppress the next retry.
  if (adoptionResponse === null) {
    return retainAfterAdoptionFailure(false)
  }
  if (adoptionThrew) {
    return retainAfterAdoptionFailure(isStableAdoptionFailure(thrownAdoptionError))
  }
  if (!isRpcResponse(adoptionResponse)) {
    // Malformed results are stable protocol faults for this semantic frame; bounded deduplication is safe.
    return retainAfterAdoptionFailure(true)
  }
  if (!isCurrent()) {
    return null
  }
  if (!adoptionResponse.ok) {
    return retainAfterAdoptionFailure(isStableAdoptionFailure(adoptionResponse))
  }
  if (!isAdoptionResult(adoptionResponse.result)) {
    return retainAfterAdoptionFailure(true)
  }
  if (adoptionResponse.result.snapshot.worktree !== snapshot.worktree) {
    // Another worktree’s valid reply is stale routing, not protocol incompatibility; retry on replay.
    return retainAfterAdoptionFailure(false)
  }

  const adoptedSnapshot = await readClientSessionSnapshotAfterAdoption({
    environmentId,
    worktreeId: snapshot.worktree,
    expectedEnvironmentPairingRevision,
    expectedRuntimeId: expectedRuntimeId ?? getSessionTabsRuntimeIdFromResponse(adoptionResponse),
    call,
    isCurrent: isRecoveryCurrent
  })
  if (!isRecoveryCurrent()) {
    return null
  }
  if (!adoptedSnapshot) {
    return retainAfterAdoptionFailure(false)
  }
  noteHostIssuedPaneHandles(
    environmentId,
    adoptedSnapshot,
    expectedEnvironmentPairingRevision,
    expectedRuntimeId ?? getSessionTabsRuntimeIdFromResponse(adoptionResponse)
  )
  const adoptedRows = terminalRowsBySurface(adoptedSnapshot)
  const missingClaims = claimedSurfaces.filter((surface) => {
    const rows = adoptedRows.get(surfaceKey(surface.tabId, surface.leafId))
    return !rows?.some(isValidReadySurface)
  })
  cacheRetainedSurfaces(environmentId, snapshot, missingClaims, expectedEnvironmentPairingRevision)
  return withRecheck(
    mergeAdoptionResponse(adoptedSnapshot, retainedSurfaces, missingClaims, removed)
  )
}

function normalizeOptions(
  optionsOrCall: TerminalOrphanRecoveryOptions | TerminalOrphanRecoveryCall | undefined
): TerminalOrphanRecoveryOptions {
  return typeof optionsOrCall === 'function' ? { call: optionsOrCall } : (optionsOrCall ?? {})
}

export function recoverWebSessionTerminalOrphansBeforeApply(
  state: TerminalOrphanRecoveryState,
  frame: RuntimeMobileSessionTabsResult,
  environmentId: string,
  optionsOrCall?: TerminalOrphanRecoveryOptions | TerminalOrphanRecoveryCall
): Promise<RuntimeMobileSessionTabsResult | null> {
  const options = normalizeOptions(optionsOrCall)
  // Every delta enters here; recover previously sent proofs per the negotiated ledger contract.
  const snapshot = suppressCancelledStructuredSessionTabs(
    mergeRetainedTerminalRetirementProofs(environmentId, frame),
    { kind: 'environment', environmentId },
    options.cancelledChatSessionIds
  )
  const key = recoveryKey(
    environmentId,
    snapshot.worktree,
    options.expectedEnvironmentPairingRevision
  )
  if (isRemovedSnapshot(snapshot)) {
    supersedeTerminalRecovery(key)
    clearUnboundAbsenceRecheckStateForWorktree(environmentId, snapshot.worktree)
    return Promise.resolve(snapshot)
  }
  const prepared = prepareTerminalOrphanRecovery(state, snapshot, environmentId)
  const effectiveRuntimeId =
    options.expectedRuntimeId ??
    classifyHostClosedTabSupport(environmentId, options.expectedEnvironmentPairingRevision)
      .verifiedRuntimeId ??
    undefined
  if (canSnapshotClearUnboundAbsences(environmentId, snapshot, effectiveRuntimeId)) {
    noteHostIssuedPaneHandles(
      environmentId,
      snapshot,
      options.expectedEnvironmentPairingRevision,
      effectiveRuntimeId
    )
    for (const tab of snapshot.tabs) {
      if (tab.type === 'terminal' && isValidReadySurface(tab)) {
        clearSurfaceInventoryAbsence({
          environmentId,
          snapshot,
          surface: { surfaceKey: surfaceKey(tab.parentTabId, tab.leafId) },
          expectedEnvironmentPairingRevision: options.expectedEnvironmentPairingRevision,
          expectedRuntimeId: effectiveRuntimeId
        })
      }
    }
  }
  for (const surface of prepared.observed) {
    clearSurfaceInventoryAbsence({
      environmentId,
      snapshot,
      surface,
      expectedEnvironmentPairingRevision: options.expectedEnvironmentPairingRevision,
      expectedRuntimeId: effectiveRuntimeId
    })
  }
  if (
    prepared.candidates.length === 0 &&
    prepared.unresolved.length === 0 &&
    prepared.retained.length === 0
  ) {
    supersedeTerminalRecovery(key)
    return Promise.resolve(snapshot)
  }
  if (prepared.candidates.length === 0 && prepared.unresolved.length === 0) {
    // Supersede queued recovery but retain stale off-tree evidence.
    supersedeTerminalRecovery(key)
    return Promise.resolve(mergeRetainedTerminalSurfaces(snapshot, prepared.retained))
  }
  const call: TerminalOrphanRecoveryCall =
    options.call ??
    (async (args) => {
      const response = await callRuntimeEnvironmentWithRevision({
        environmentId,
        method: args.method,
        params: args.params,
        timeoutMs: args.timeoutMs,
        expectedEnvironmentPairingRevision: options.expectedEnvironmentPairingRevision,
        ...(args.expectedEnvironmentRuntimeId
          ? { expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId }
          : {})
      })
      if (isRpcResponse(response)) {
        return response
      }
      const code = 'invalid_runtime_response'
      return {
        id: 'invalid-runtime-response',
        ok: false,
        error: { code, message: code }
      }
    })
  return enqueueLatestTerminalRecovery(key, (isCurrent) =>
    recoverTerminalOrphans(
      state,
      snapshot,
      environmentId,
      call,
      options.expectedEnvironmentPairingRevision,
      effectiveRuntimeId,
      isCurrent,
      options.getCurrentState
    )
  )
}
