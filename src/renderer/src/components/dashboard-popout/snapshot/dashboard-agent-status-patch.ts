import { agentShownMessage } from '#shared/agent-status/presentation/agent-shown-message'
import { agentRowStateDecaysAfter } from '../../../../../shared/agent-status/presentation/agent-row-decay-state'
import { agentVerdictDisplayMark } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { interactivePromptLabel } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { sayNativeChatApprovalTranslated } from '../../native-chat/prompts/native-chat-interactive-prompt'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  dashboardCardBaseDisplayState,
  dashboardStatusOrder,
  type DashboardCard,
  type DashboardCardSubagent,
  type DashboardSnapshot
} from '#shared/agent-status/presentation/dashboard-snapshot'
import { dashboardBucketForDotState } from '@/store/slices/agent-status/projection/dashboard-card-bucket'
import { dashboardCardDotState } from '@/store/slices/agent-status/projection/dashboard-row-bucket'
import { isAgentTurnUnacknowledged } from '@/attention/agent-attention-acknowledgement'
import {
  dashboardCardIndex,
  replaceDashboardCards
} from '../../dashboard/snapshot/dashboard-card-changes'

type DashboardAgentStatusPatchResult = {
  matched: boolean
  snapshot: DashboardSnapshot
}

function acceptsStatus(card: DashboardCard, event: AgentStatusIpcPayload): boolean {
  const at = card.statusUpdatedAt ?? 0
  if (event.receivedAt !== at) {
    return event.receivedAt > at
  }
  if (event.isReplay) {
    return false
  }
  const before = card.statusOrder
  const after = event.observation
  if (before && after && before.authorityId === after.authorityId) {
    return (
      after.incarnation > before.incarnation ||
      (after.incarnation === before.incarnation && after.revision > before.revision)
    )
  }
  return event.state !== card.dotState && event.stateStartedAt >= card.stateChangedAt
}

type LiveStatus = {
  card: DashboardCard
  connectionId: string | null
}

function snapshotBehind(card: DashboardCard, live: DashboardCard, now: number): boolean {
  if (
    (live.statusDecaysAt !== undefined && live.statusDecaysAt < now) ||
    card.ptyId !== live.ptyId ||
    card.worktreeId !== live.worktreeId ||
    card.executionHostId !== live.executionHostId ||
    card.agentType !== live.agentType
  ) {
    return false
  }
  const incoming = card.statusOrder
  const current = live.statusOrder
  if (
    incoming &&
    current &&
    (incoming.authorityId !== current.authorityId || incoming.incarnation !== current.incarnation)
  ) {
    return false
  }
  const at = card.statusUpdatedAt ?? 0
  const latest = live.statusUpdatedAt ?? 0
  if (at !== latest) {
    return at < latest
  }
  return incoming && current
    ? incoming.revision < current.revision
    : card.stateChangedAt < live.stateChangedAt
}

/** Only live rows the main renderer has not caught up with survive a full snapshot. */
export class DashboardStatusUpdates {
  private pending = new Map<string, LiveStatus>()

  record(card: DashboardCard, connectionId: string | null): void {
    this.pending.set(card.paneKey, { card, connectionId })
  }

  clear(event: AgentStatusClearIpcPayload): void {
    if ('paneKey' in event) {
      this.pending.delete(event.paneKey)
      return
    }
    for (const [key, live] of this.pending) {
      if (
        live.connectionId === event.connectionId &&
        (live.card.statusUpdatedAt ?? 0) <= event.clearedAt
      ) {
        this.pending.delete(key)
      }
    }
  }

  reconcile(snapshot: DashboardSnapshot, now = snapshot.generatedAt): DashboardSnapshot {
    if (!this.pending.size) {
      return snapshot
    }
    const remaining = new Map<string, LiveStatus>()
    let cards: DashboardCard[] | undefined
    for (const [index, card] of snapshot.cards.entries()) {
      const pending = this.pending.get(card.paneKey)
      if (!pending || !snapshotBehind(card, pending.card, now)) {
        continue
      }
      remaining.set(card.paneKey, pending)
      const live = pending.card
      cards ??= snapshot.cards.slice()
      cards[index] = {
        ...card,
        bucket: live.bucket,
        dotState: live.dotState,
        verdict: live.verdict,
        workingMode: live.workingMode,
        task: live.task,
        lastUserMessage: live.lastUserMessage,
        lastAgentMessage: live.lastAgentMessage,
        subagents: live.subagents,
        askSummary: live.askSummary,
        unseen: live.unseen,
        stateChangedAt: live.stateChangedAt,
        statusUpdatedAt: live.statusUpdatedAt,
        statusOrder: live.statusOrder,
        statusDecaysAt: live.statusDecaysAt,
        finishedAt: live.finishedAt
      }
    }
    this.pending = remaining
    return cards ? { ...snapshot, cards } : snapshot
  }
}

function patchedSubagents(
  card: DashboardCard,
  event: AgentStatusIpcPayload
): DashboardCardSubagent[] | undefined {
  // Producers omit the field when the roster is empty, so absent means none, as the store reads it.
  return event.subagents?.map((subagent) => ({
    id: `${card.paneKey}\u0000subagent:${subagent.id}`,
    name: subagent.description || subagent.agentType || 'unknown',
    dotState: dashboardCardDotState(subagent.state)
  }))
}

export function patchDashboardSnapshotFromAgentStatus(
  snapshot: DashboardSnapshot,
  event: AgentStatusIpcPayload,
  updates?: DashboardStatusUpdates
): DashboardAgentStatusPatchResult {
  if (event.providerSessionOnly || event.programStatusOnly) {
    return { matched: true, snapshot }
  }
  const index = dashboardCardIndex(snapshot.cards, event.paneKey)
  if (index === -1) {
    return { matched: false, snapshot }
  }
  const card = snapshot.cards[index]
  if (
    !acceptsStatus(card, event) ||
    (event.worktreeId !== undefined && event.worktreeId !== card.worktreeId)
  ) {
    return { matched: true, snapshot }
  }

  const stateChanged =
    event.stateStartedAt > card.stateChangedAt ||
    (event.stateStartedAt === card.stateChangedAt && event.state !== card.dotState)
  const restatesTurn = event.state === 'done' && event.sessionBoundary === true
  // An OMP boundary clears the prompt and reply because the conversation they belonged to is gone.
  const dropsConversation = restatesTurn && event.agentType === 'omp'
  // Why ack 0: the event is a live turn and the pop-out holds no acks; the next snapshot has them.
  const unseen =
    stateChanged && !restatesTurn ? isAgentTurnUnacknowledged(0, event.stateStartedAt) : card.unseen
  const dotState = event.state
  const workingMode =
    event.state === 'working' && event.workingMode === 'monitoring' ? event.workingMode : undefined
  const bucket = dashboardBucketForDotState(
    dashboardCardBaseDisplayState({ dotState, workingMode, unseen })
  )
  const nextCard: DashboardCard = {
    ...card,
    ...(event.agentType ? { agentType: event.agentType } : {}),
    ...(event.prompt
      ? { task: event.prompt, lastUserMessage: event.prompt }
      : dropsConversation
        ? { task: '', lastUserMessage: undefined }
        : {}),
    ...(event.lastAssistantMessage !== undefined || dropsConversation
      ? { lastAgentMessage: agentShownMessage(event.lastAssistantMessage) || undefined }
      : {}),
    ...(event.orchestration?.parentPaneKey
      ? { parentPaneKey: event.orchestration.parentPaneKey }
      : {}),
    bucket,
    dotState,
    verdict: agentVerdictDisplayMark(event) ?? undefined,
    workingMode,
    unseen,
    stateChangedAt: stateChanged ? event.stateStartedAt : card.stateChangedAt,
    statusUpdatedAt: event.receivedAt,
    statusOrder: dashboardStatusOrder(event.observation),
    statusDecaysAt: agentRowStateDecaysAfter({
      state: event.state,
      agentType: event.agentType ?? card.agentType,
      workingMode: event.workingMode,
      mainAgent: event.mainAgent,
      restoredUnconfirmed: event.restoredUnconfirmed,
      updatedAt: event.receivedAt,
      evidenceObservedAt: event.evidenceObservedAt
    }),
    finishedAt:
      dotState === 'done' && stateChanged && !restatesTurn ? event.stateStartedAt : card.finishedAt,
    askSummary:
      bucket === 'attention'
        ? event.interactivePrompt !== undefined
          ? interactivePromptLabel(
              event.interactivePrompt,
              event.toolName,
              event.agentType ?? card.agentType,
              sayNativeChatApprovalTranslated
            )
          : card.askSummary
        : undefined,
    subagents: patchedSubagents(card, event)
  }
  updates?.record(nextCard, event.connectionId)
  const cards = replaceDashboardCards(snapshot.cards, new Map([[index, nextCard]]))
  return {
    matched: true,
    snapshot: { ...snapshot, generatedAt: Math.max(snapshot.generatedAt, event.receivedAt), cards }
  }
}
