import {
  failedTerminalTurn,
  type TerminalSwitchFailure
} from '#shared/remote-runtime/session-graph/runtime-client-events'
import { paneIsPlaced, paneCanReceiveHookCompletion } from './agent-hook-completion-pane-lifetime'
import { useAppStore } from '@/store'
import { createAgentCompletionCoordinator } from '@/components/terminal-pane/agent-completion/agent-completion-coordinator'
import type {
  AgentCompletionCoordinator,
  AgentCompletionStatusSnapshot
} from '@/components/terminal-pane/agent-completion/agent-completion-coordinator-types'
import type { TerminalProcessInspection as RuntimeTerminalProcessInspection } from '../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { dispatchTerminalNotification } from '../../notifications/dispatch-terminal-notification'
import { getPtyIdForPaneKey } from '../../../../lib/pane-manager/pane-layout/pane-key-pty-id'
import { dispatchAgentHookTerminalLifecycle } from '@/components/terminal-pane/agent-completion/agent-hook-terminal-lifecycle'
import { isAgentTaskCompleteTrackingEnabledFromState as isAgentHookCompletionTrackingEnabled } from '../../notifications/agent-task-complete-policy'
import {
  shouldSyncAgentHookCompletionForStoreUpdate,
  type AgentHookCompletionStoreSnapshot
} from './agent-hook-completion-store-sync'
import { hookTurnEndEvidence } from './agent-hook-turn-end-capability'
import {
  discardHookLaneCompletionRequests,
  submitHookLaneCompletion
} from './agent-hook-completion-revision-hold'
import * as finishDrops from '@/attention/agent-finish-drop-breadcrumb'

import type {
  CoordinatorEntry,
  PaneCoordinatorLivenessSnapshot
} from './agent-hook-completion-notification-types'

const coordinatorsByPaneKey = new Map<string, CoordinatorEntry>()
const paneKeysRequiringFreshWorking = new Set<string>()
let wasAgentTaskCompleteTrackingEnabled: boolean | undefined
let requireFreshWorkingForNewTrackingCoordinators = false
let lastPrunedLivenessSnapshot: PaneCoordinatorLivenessSnapshot | null = null

function disposeCoordinatorForPaneKey(paneKey: string): void {
  coordinatorsByPaneKey.get(paneKey)?.coordinator.dispose()
  coordinatorsByPaneKey.delete(paneKey)
  discardHookLaneCompletionRequests(paneKey)
  paneKeysRequiringFreshWorking.delete(paneKey)
}

function pruneClosedPaneCoordinators(): void {
  // Module-scoped coordinators outlive panes unless close/sleep liveness changes prune them.
  if (coordinatorsByPaneKey.size === 0 && paneKeysRequiringFreshWorking.size === 0) {
    lastPrunedLivenessSnapshot = null
    return
  }
  const state = useAppStore.getState()
  const livenessSnapshot: PaneCoordinatorLivenessSnapshot = {
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    terminalLayoutsByTabId: state.terminalLayoutsByTabId,
    suppressedPtyExitIds: state.suppressedPtyExitIds
  }
  if (
    lastPrunedLivenessSnapshot?.tabsByWorktree === livenessSnapshot.tabsByWorktree &&
    lastPrunedLivenessSnapshot.ptyIdsByTabId === livenessSnapshot.ptyIdsByTabId &&
    lastPrunedLivenessSnapshot.terminalLayoutsByTabId === livenessSnapshot.terminalLayoutsByTabId &&
    lastPrunedLivenessSnapshot.suppressedPtyExitIds === livenessSnapshot.suppressedPtyExitIds
  ) {
    return
  }
  lastPrunedLivenessSnapshot = livenessSnapshot
  for (const [paneKey, entry] of coordinatorsByPaneKey) {
    if (entry.ownerWindowClosed) {
      if (!state.agentStatusByPaneKey.has(paneKey)) {
        disposeCoordinatorForPaneKey(paneKey)
      }
    } else if (!paneIsPlaced(paneKey)) {
      finishDrops.recordPrunedPendingFinish(entry.worktreeId, paneKey, entry.coordinator)
      disposeCoordinatorForPaneKey(paneKey)
    }
  }
  for (const paneKey of paneKeysRequiringFreshWorking) {
    if (
      !coordinatorsByPaneKey.get(paneKey)?.ownerWindowClosed &&
      !paneCanReceiveHookCompletion(paneKey)
    ) {
      paneKeysRequiringFreshWorking.delete(paneKey)
    }
  }
  if (coordinatorsByPaneKey.size === 0 && paneKeysRequiringFreshWorking.size === 0) {
    lastPrunedLivenessSnapshot = null
  }
}

function isAgentTaskCompleteTrackingEnabled(): boolean {
  return isAgentHookCompletionTrackingEnabled(useAppStore.getState())
}

function syncAgentTaskCompleteTrackingEnabled(enabled: boolean): void {
  if (wasAgentTaskCompleteTrackingEnabled === undefined) {
    wasAgentTaskCompleteTrackingEnabled = enabled
    requireFreshWorkingForNewTrackingCoordinators = !enabled
    return
  }
  if (enabled !== wasAgentTaskCompleteTrackingEnabled) {
    requireFreshWorkingForNewTrackingCoordinators = true
    for (const paneKey of coordinatorsByPaneKey.keys()) {
      paneKeysRequiringFreshWorking.add(paneKey)
    }
  }
  wasAgentTaskCompleteTrackingEnabled = enabled
}

export function syncAgentHookCompletionNotificationSettings(): boolean {
  pruneClosedPaneCoordinators()
  const enabled = isAgentTaskCompleteTrackingEnabled()
  syncAgentTaskCompleteTrackingEnabled(enabled)
  return enabled
}

export function syncAgentHookCompletionNotificationsForStoreUpdate(
  current: AgentHookCompletionStoreSnapshot,
  previous: AgentHookCompletionStoreSnapshot
): boolean {
  // Title/status writes cannot invalidate coordinator liveness; avoid pruning on that high-rate path.
  if (!shouldSyncAgentHookCompletionForStoreUpdate(current, previous)) {
    return false
  }
  if (wasAgentTaskCompleteTrackingEnabled === undefined) {
    syncAgentTaskCompleteTrackingEnabled(isAgentHookCompletionTrackingEnabled(previous))
  }
  syncAgentHookCompletionNotificationSettings()
  return true
}

function completionPtyId(paneKey: string): string | null {
  return getPtyIdForPaneKey(paneKey) ?? coordinatorsByPaneKey.get(paneKey)?.ptyId ?? null
}

function hookLaneDispatchEnabled(paneKey: string): boolean {
  return isAgentTaskCompleteTrackingEnabled() && !paneKeysRequiringFreshWorking.has(paneKey)
}

function hookLaneOwnsTurnEnd(paneKey: string, snapshot: AgentCompletionStatusSnapshot): boolean {
  return hookTurnEndEvidence(completionPtyId(paneKey), snapshot) === 'identified'
}

function createCoordinator(paneKey: string, worktreeId: string): AgentCompletionCoordinator {
  return createAgentCompletionCoordinator({
    paneKey,
    statusLane: 'hook',
    getPtyId: () => getPtyIdForPaneKey(paneKey),
    usesHookTurnEnds: (snapshot) => hookLaneOwnsTurnEnd(paneKey, snapshot),
    inspectProcess: async (): Promise<RuntimeTerminalProcessInspection> => ({
      foregroundProcess: null,
      hasChildProcesses: false
    }),
    dispatchHookLifecycle: (payload) => {
      dispatchAgentHookTerminalLifecycle(paneKey, payload)
    },
    onHookDispatchRefused: (kind, reason) =>
      finishDrops.recordHookDispatchRefused(kind, reason, worktreeId, paneKey),
    dispatchCompletion: (title, meta) => {
      if (!hookLaneDispatchEnabled(paneKey)) {
        finishDrops.recordHookLaneDisabled(worktreeId, paneKey)
        return
      }
      const snapshot = meta?.agentStatus
      submitHookLaneCompletion(paneKey, snapshot, {
        keepsAuthority: () =>
          hookLaneDispatchEnabled(paneKey) &&
          coordinatorsByPaneKey.has(paneKey) &&
          snapshot !== undefined &&
          hookLaneOwnsTurnEnd(paneKey, snapshot),
        submit: (onDispatchResult) =>
          dispatchTerminalNotification(worktreeId, {
            source: 'agent-task-complete',
            terminalTitle: title,
            paneKey,
            ...(coordinatorsByPaneKey.get(paneKey)?.ownerWindowClosed
              ? { ownerWindowClosed: true }
              : {}),
            ...(snapshot ? { agentStatusSnapshot: snapshot } : {}),
            onDispatchResult
          })
      })
    },
    dispatchAttention: (title, meta) => {
      if (!hookLaneDispatchEnabled(paneKey)) {
        finishDrops.recordHookLaneDisabled(worktreeId, paneKey)
        return
      }
      // Native settings call this task complete, but snapshot state must label the alert needs input.
      dispatchTerminalNotification(worktreeId, {
        source: 'agent-task-complete',
        terminalTitle: title,
        paneKey,
        ...(coordinatorsByPaneKey.get(paneKey)?.ownerWindowClosed
          ? { ownerWindowClosed: true }
          : {}),
        agentStatusSnapshot: meta.agentStatus
      })
    },
    readCurrentAgentStatus: () => useAppStore.getState().agentStatusByPaneKey.get(paneKey),
    subscribeCurrentAgentStatus: (onChange) => subscribePaneAgentStatus(paneKey, onChange),
    isLive: () =>
      coordinatorsByPaneKey.get(paneKey)?.ownerWindowClosed === true
        ? useAppStore.getState().agentStatusByPaneKey.has(paneKey)
        : paneIsPlaced(paneKey)
  })
}

export function dispatchSwitchFailure(failure: TerminalSwitchFailure, ptyId?: string) {
  const payload = failedTerminalTurn(failure)
  const { worktreeId, paneKey, ownerWindowClosed } = failure
  const binding = { paneKey, ownerWindowClosed, agentStatusSnapshot: payload }
  dispatchTerminalNotification(worktreeId, { source: 'agent-task-complete', ...binding })
  if (ptyId) {
    const seed = { paneKey, worktreeId, payload, ptyId, seedOnly: true }
    observeAgentHookCompletionForNotification(seed)
  } else {
    coordinatorsByPaneKey.get(paneKey)?.coordinator.seedHookStatus(payload)
  }
}

export function observeAgentHookCompletionForNotification({
  paneKey,
  worktreeId,
  payload,
  ptyId: matchedPtyId,
  seedOnly,
  observeOnly,
  ownerWindowClosed,
  hostAttestedEdge
}: {
  paneKey: string
  worktreeId: string
  payload: AgentCompletionStatusSnapshot
  ptyId?: string
  seedOnly?: boolean
  observeOnly?: boolean
  ownerWindowClosed?: boolean
  /** A hidden window's woken mirror saw the host end this turn or ask for input since the hide. */
  hostAttestedEdge?: boolean
}): void {
  if (observeOnly === true) {
    // Main reopened or another window owns this pane now: drop any stale closed-owner delegate coordinator.
    if (coordinatorsByPaneKey.get(paneKey)?.ownerWindowClosed) {
      disposeCoordinatorForPaneKey(paneKey)
    }
    return
  }
  // Why: replay seeds already passed indexed snapshot ownership; re-resolving every row makes startup batches quadratic.
  if (seedOnly !== true) {
    pruneClosedPaneCoordinators()
    if (ownerWindowClosed !== true && !paneCanReceiveHookCompletion(paneKey)) {
      finishDrops.recordFinishOnPaneNotLive(worktreeId, paneKey, payload.state)
      return
    }
  }

  const trackingEnabled = isAgentTaskCompleteTrackingEnabled()
  if (seedOnly === true) {
    syncAgentTaskCompleteTrackingEnabled(trackingEnabled)
  } else {
    syncAgentHookCompletionNotificationSettings()
  }

  const ptyId = matchedPtyId ?? getPtyIdForPaneKey(paneKey)
  let entry = coordinatorsByPaneKey.get(paneKey)
  if (!entry || entry.worktreeId !== worktreeId) {
    entry?.coordinator.dispose()
    discardHookLaneCompletionRequests(paneKey)
    entry = {
      worktreeId,
      ptyId,
      ownerWindowClosed: ownerWindowClosed === true,
      coordinator: createCoordinator(paneKey, worktreeId)
    }
    coordinatorsByPaneKey.set(paneKey, entry)
    if (requireFreshWorkingForNewTrackingCoordinators) {
      paneKeysRequiringFreshWorking.add(paneKey)
    }
  }
  entry.ownerWindowClosed = ownerWindowClosed === true
  entry.ptyId = ptyId ?? entry.ptyId
  // Suppressed alerts still require accepted hooks to release pane-owned cursor/cache effects after quiet time.
  // Why: the fresh-working gate keeps turns that ended before tracking began from announcing. A
  // wake edge the host attests ended (or asked) after this window last saw the pane, which a window
  // minimized before the turn began can learn no other way.
  if (
    trackingEnabled &&
    ((payload.state === 'working' && payload.turnCompletedAt === undefined) ||
      (hostAttestedEdge === true && seedOnly !== true))
  ) {
    paneKeysRequiringFreshWorking.delete(paneKey)
  }
  // Why: a host can project a turn end or needs-input without naming its agent, and a window that
  // never saw the turn has no other agent evidence; the host's attested edge is that evidence.
  if (trackingEnabled && hostAttestedEdge === true && seedOnly !== true) {
    entry.coordinator.establishHostAttestedAgentEvidence()
  }
  // Why: on a legacy pane the host's end facts must not change main's done identity or replay guard.
  const { turnEndedAt: _turnEndedAt, turnEndDisposition: _disposition, ...legacyPayload } = payload
  const observed = hookTurnEndEvidence(entry.ptyId, payload) === 'legacy' ? legacyPayload : payload
  if (seedOnly === true) {
    entry.coordinator.seedHookStatus(observed)
  } else {
    entry.coordinator.observeHookStatus(observed)
  }
}

// Why: asked of the lane itself so title lanes defer only where it would announce: live, agent evidence, not re-arming.
export function hookLaneCanAnnouncePaneTurnEnd(paneKey: string): boolean {
  const coordinator = coordinatorsByPaneKey.get(paneKey)?.coordinator
  return coordinator?.canAnnounceCompletion() === true && hookLaneDispatchEnabled(paneKey)
}

export function hasPendingHookLaneCompletion(paneKey: string, ptyId: string | null): boolean {
  return (
    coordinatorsByPaneKey.get(paneKey)?.coordinator.hasPendingHookDoneCompletion() === true &&
    hookTurnEndEvidence(ptyId, useAppStore.getState().agentStatusByPaneKey.get(paneKey)) ===
      'identified'
  )
}

export function subscribePaneAgentStatus(paneKey: string, onChange: () => void): () => void {
  return useAppStore.getState().agentStatusByPaneKey.subscribe(paneKey, onChange)
}

export function clearAgentHookCompletionCoordinator(paneKey: string): void {
  if (coordinatorsByPaneKey.has(paneKey) || paneKeysRequiringFreshWorking.has(paneKey)) {
    disposeCoordinatorForPaneKey(paneKey)
  }
}

export function resetAgentHookCompletionNotificationCoordinators(): void {
  for (const [paneKey, entry] of coordinatorsByPaneKey) {
    entry.coordinator.dispose()
    discardHookLaneCompletionRequests(paneKey)
  }
  coordinatorsByPaneKey.clear()
  paneKeysRequiringFreshWorking.clear()
  lastPrunedLivenessSnapshot = null
  wasAgentTaskCompleteTrackingEnabled = isAgentTaskCompleteTrackingEnabled()
  requireFreshWorkingForNewTrackingCoordinators = !wasAgentTaskCompleteTrackingEnabled
}
