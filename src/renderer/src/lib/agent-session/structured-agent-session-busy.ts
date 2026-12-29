import { sharedPromiseSettlementWaiters } from '../../../../shared/concurrency/promise-settlement-waiters'
import { useAppStore } from '@/store'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { agentChildWorkLiveness } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import { getStructuredAgentSessionLaunchLifecycle } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { structuredAgentSessionLaunchHasRetainedInput } from '@/lib/agent-session/launch/structured-agent-session-launch-input'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getStructuredAgentSessionPendingSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { getStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { findStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import type { StructuredAgentSessionAdmission } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { structuredSessionBackgroundTasksHoldWork } from '../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type {
  AgentSessionHistoryPage,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import { structuredAgentSessionSendSwitchesAgent } from '#shared/agent-session/requests/structured-agent-session-send-delivery'

function summaryBusy(summary: AgentSessionStatusSummary | null | undefined): boolean {
  return (
    summary?.status !== 'idle' ||
    summary.hostExecutionPhase === 'starting' ||
    agentChildWorkLiveness(summary.children ?? summary.backgroundTasks) !== null
  )
}

/** An open worker task holds such a card, and the host then names no next message. */
function holdsQueuedAgentSwitch(
  cards: AgentSessionHistoryPage['queuedMessages'],
  currentAgent: string | undefined
): boolean {
  return (
    cards?.some(
      (card) =>
        card.state === 'waiting' &&
        !card.paused &&
        !card.queuePaused &&
        structuredAgentSessionSendSwitchesAgent(card.targetAgent, currentAgent)
    ) === true
  )
}

const BUSY_CHECK_TIMEOUT_MS = 2_000

function structuredAgentSessionBusyCheck(workspaceId: string, tab: Tab) {
  const target = structuredAgentSessionTargetForHost(tab.executionHostId)
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const pairing = (): number | undefined =>
    environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
  const runtime = (): string | undefined =>
    environmentId ? readRuntimeHostStatusEntry(environmentId)?.status?.runtimeId : undefined
  const identity = (item: Tab | undefined) => [
    item?.worktreeId,
    item?.contentType,
    item?.entityId,
    item?.executionHostId,
    pairing(),
    runtime()
  ]
  const captured = identity(tab)
  const valid = (): boolean =>
    identity(
      useAppStore.getState().unifiedTabsByWorktree[workspaceId]?.find((item) => item.id === tab.id)
    ).every((value, index) => value === captured[index])
  const localBusy = (): boolean | undefined => {
    const state = useAppStore.getState()
    const status = state.agentStatusByPaneKey.get(chatPaneKey(tab.entityId))?.state
    const launch = getStructuredAgentSessionLaunchLifecycle(workspaceId, tab.entityId)
    const feed = target && getStructuredAgentSessionStatusFeed(target)
    const summary = feed?.getSnapshot().get(tab.entityId)
    if (
      (status && status !== 'done') ||
      launch === 'pending' ||
      (launch === 'visibility-unknown' &&
        !structuredAgentSessionLaunchHasRetainedInput(workspaceId, tab.entityId)) ||
      getStructuredAgentSessionPendingSends(tab.entityId).some(
        (entry) => entry.phase === 'sending'
      ) ||
      summary?.hostExecutionPhase === 'starting' ||
      (summary?.status && summaryBusy(summary))
    ) {
      return true
    }
    if (launch === 'failed' && !summary && target) {
      return false
    }
    return !feed || feed.getSessionObservation(tab.entityId) !== 'live' ? true : undefined
  }
  const read = async (signal: AbortSignal, deadline: number): Promise<boolean> => {
    if (!target) {
      return true
    }
    const result = await callRuntimeRpc(
      target,
      'agentSession.history',
      { sessionId: tab.entityId, direction: 'tail', limit: 1 },
      {
        signal,
        timeoutMs: BUSY_CHECK_TIMEOUT_MS,
        expectedEnvironmentPairingRevision: pairing(),
        expectedEnvironmentRuntimeId: runtime()
      }
    )
    const page = result.page
    const summary = getStructuredAgentSessionStatusFeed(target).getSnapshot().get(tab.entityId)
    if (
      !result.ok ||
      signal.aborted ||
      Date.now() >= deadline ||
      page.hasNewer ||
      structuredSessionBackgroundTasksHoldWork(page.backgroundTasks) ||
      page.nextQueuedMessageId != null ||
      holdsQueuedAgentSwitch(page.queuedMessages, summary?.agent ?? tab.agentSessionAgent) ||
      page.latestTurn?.turn.state === 'running' ||
      page.latestTurn?.turn.state === 'unverifiable'
    ) {
      return true
    }
    return (
      page.working !== false ||
      page.actionablePromptIds?.length !== 0 ||
      page.latestTurn === undefined ||
      page.nextQueuedMessageId === undefined ||
      page.backgroundTasks === undefined
    )
  }
  return { target, valid, localBusy, read }
}

/** Answers without waiting: true once the chat has work this app can see, or had a send since the watch began. */
export function watchStructuredAgentSessionWork(workspaceId: string, tab: Tab): () => boolean {
  const { target, valid, localBusy } = structuredAgentSessionBusyCheck(workspaceId, tab)
  const findOwner = () =>
    findStructuredAgentSessionReadOwner(tab.entityId, target, tab.executionHostId ?? '')
  const owner = findOwner()
  const sentSinceStart = owner?.watchSends()
  return () =>
    !valid() ||
    // Another owner may have settled sends this watch never saw.
    findOwner() !== owner ||
    sentSinceStart?.() === true ||
    localBusy() === true
}

/** Reads whether the chat has work. Unlike an admission, it never cancels one already in progress there. */
export async function structuredAgentSessionHasWork(
  workspaceId: string,
  tab: Tab,
  timeoutMs: number
): Promise<boolean> {
  const { localBusy, read } = structuredAgentSessionBusyCheck(workspaceId, tab)
  const startedWork = watchStructuredAgentSessionWork(workspaceId, tab)
  if (startedWork()) {
    return true
  }
  if (localBusy() === false) {
    return false
  }
  const waitMs = Math.min(timeoutMs, BUSY_CHECK_TIMEOUT_MS)
  const deadline = Date.now() + waitMs
  const query = new AbortController()
  const busy = await sharedPromiseSettlementWaiters(read(query.signal, deadline))
    .wait({ timeoutMs: waitMs })
    .catch(() => true)
    .finally(() => query.abort())
  return busy || Date.now() >= deadline || startedWork()
}

export function admitStructuredAgentSession(
  workspaceId: string,
  tab: Tab,
  intent: string,
  effect: (busy: boolean, attempt: StructuredAgentSessionAdmission) => void | Promise<void>
): Promise<void> {
  const { target, valid, localBusy, read } = structuredAgentSessionBusyCheck(workspaceId, tab)
  const owner = getStructuredAgentSessionReadOwner(tab.entityId, target, tab.executionHostId ?? '')
  return owner.admit(`${tab.id}:${intent}`, valid, (attempt) => {
    const deadline = Date.now() + BUSY_CHECK_TIMEOUT_MS
    const apply = (busy: boolean): void | Promise<void> => {
      if (Date.now() >= deadline) {
        busy = true
      }
      if (attempt.current()) {
        return effect(busy || attempt.busy() || localBusy() === true, attempt)
      }
    }
    const local = attempt.busy() ? true : localBusy()
    if (local !== undefined) {
      return apply(local)
    }
    const query = new AbortController()
    return sharedPromiseSettlementWaiters(read(query.signal, deadline))
      .wait({
        signal: attempt.signal,
        timeoutMs: Math.max(0, deadline - Date.now())
      })
      .finally(() => query.abort())
      .then(apply, () => apply(true))
  })
}
