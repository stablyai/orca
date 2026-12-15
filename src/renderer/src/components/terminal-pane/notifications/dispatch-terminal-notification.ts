import {
  resolveTerminalNotificationOwner,
  type TerminalNotificationBinding
} from '../../../attention/notification-subject-owner'
import {
  notificationExecutionHostForOwner,
  notificationWorkspaceExecutionHostForOwner,
  notificationSourceForOwner
} from '../../../../../shared/notifications/notification-source'
import { useAppStore } from '../../../store/index'
import { isWorktreeNotificationDeliveryMuted } from '@/attention/worktree-notification-mute'
import { resolveExplicitTerminalTitleAgentType as resolveCommittedTitleAgentType } from '../../../../../shared/agent-status/title/terminal-title-agent-type'
import { buildAgentNotificationId } from '../../../../../shared/agent-status/presentation/agent-notification-id'
import { agentTurnNotificationFields } from '../../../../../shared/notifications/agent-turn-notification-fields'
import { shareCompatibleTitleIdentityGroup } from '../../../../../shared/agent-status/title/agent-title-owner'
import { isFreshNonDoneAgentStatus } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isCoordinatorOnlyNews,
  withApprovalTitle
} from '../../../../../shared/orchestration/workers/dispatched-worker-attention'
import { isBotSpawnedNewsMuted } from '../../../../../shared/bots/bot-spawned-agent-mute'
import {
  executionHostIdForNotificationOwner,
  readBotWorkspacePlace,
  terminalBellBotSpawnedNews
} from '@/attention/bot-spawned-agent'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { canonicalOrchestrationForRow } from '../../../runtime/agent-orchestration/visible-agent-orchestration'
import { readNotificationPaneTitle } from './read-notification-pane-title'
import { isSupersededAgentCompletionSnapshot } from '../agent-completion/agent-completion-snapshot-staleness'
import { isAutoApprovedAntigravityPermission } from './antigravity-auto-approved-permission'
import type {
  AgentCompletionDispatchMeta,
  AgentCompletionStatusSnapshot
} from '../agent-completion/agent-completion-coordinator-types'
import type { NotificationDispatchResult } from '../../../../../shared/notifications/notification-settings-types'
import { getPtyIdForPaneKey } from '../../../lib/pane-manager/pane-layout/pane-key-pty-id'
import {
  queryPairedTerminalLimit,
  type PairedLimitDeliver
} from './paired-terminal-limit-notification'
import { getNotificationWorkspaceLabels } from '../../../attention/notification-workspace-labels'
import { createTerminalAttentionSurface } from './terminal-attention-surface'
import {
  applyAgentAttention,
  resolveAgentAttention,
  type AgentAttentionDeliveryRequest
} from '../../../attention/agent-attention-policy'
import {
  deliverAgentAttentionNotification,
  readAgentAttentionNotificationSound
} from '../../../attention/agent-attention-notification-delivery'
import { recordAgentFinishDropped } from '@/attention/agent-finish-drop-breadcrumb'

const AGENT_NOTIFICATION_SNAPSHOT_MAX_AGE_MS = 10_000

/** Only a hook row proves a finish its coordinator hears about; a title waiting for approval outranks one. */
function completionTurnState(
  event: TerminalNotificationEvent,
  agentStatus: Pick<AgentStatusEntry, 'state'> | undefined
): AgentStatusState | undefined {
  // A title-only stop, or an agent that died mid-turn, reported to no one, so the person hears it.
  return withApprovalTitle(agentStatus?.state, event.terminalTitle)
}

function agentSnapshotMatchesExplicitTitle(
  snapshot: { agentType?: string | null } | undefined,
  explicitTitleAgentType: string | null
): boolean {
  return !snapshot || !explicitTitleAgentType || snapshot.agentType === explicitTitleAgentType
}

function hasFreshActiveHookStatus(
  snapshot: Pick<AgentStatusEntry, 'state' | 'updatedAt' | 'agentType'> | undefined,
  explicitTitleAgentType: string | null
): boolean {
  // Pi titles can wrap a live OMP hook; compatible-group frames do not prove pane reuse.
  const titleNamesDifferentKnownAgent =
    explicitTitleAgentType &&
    snapshot?.agentType &&
    snapshot.agentType !== 'unknown' &&
    !shareCompatibleTitleIdentityGroup(snapshot.agentType, explicitTitleAgentType)
  return Boolean(isFreshNonDoneAgentStatus(snapshot) && !titleNamesDifferentKnownAgent)
}

export type TerminalNotificationEvent = TerminalNotificationBinding & {
  source: 'terminal-bell' | 'agent-task-complete'
  terminalTitle?: string
  agentStatusSnapshot?: AgentCompletionStatusSnapshot
  agentCompletionSource?: AgentCompletionDispatchMeta['source']
  /** Main delegated this hook to a fallback window while the owning main window is closed (D10). */
  ownerWindowClosed?: boolean
  /** Main's answer to the delivery request this event sends (null: no answer). */
  onDispatchResult?: (result: NotificationDispatchResult | null) => void
}

/** Stable dispatcher reads labels at dispatch time to avoid per-pane store subscriptions and fresh allWorktrees arrays. */
export function dispatchTerminalNotification(
  worktreeId: string,
  event: TerminalNotificationEvent
): boolean {
  const state = useAppStore.getState()
  const terminalTitle =
    event.terminalTitle ??
    (event.source === 'terminal-bell'
      ? readNotificationPaneTitle(state, worktreeId, event.paneKey)
      : null)
  // Explicit completion-title identity rejects other-agent snapshot prompts/timing as pane-reuse residue.
  const explicitTitleAgentType =
    event.source === 'agent-task-complete' && event.terminalTitle
      ? resolveCommittedTitleAgentType(event.terminalTitle)
      : null
  const storedAgentStatus =
    event.source === 'agent-task-complete' && event.paneKey
      ? state.agentStatusByPaneKey.get(event.paneKey)
      : undefined
  const eventAgentStatusSnapshot =
    event.source === 'agent-task-complete' &&
    agentSnapshotMatchesExplicitTitle(event.agentStatusSnapshot, explicitTitleAgentType)
      ? event.agentStatusSnapshot
      : undefined
  const freshStoredAgentStatus =
    storedAgentStatus &&
    Date.now() - storedAgentStatus.updatedAt <= AGENT_NOTIFICATION_SNAPSHOT_MAX_AGE_MS &&
    agentSnapshotMatchesExplicitTitle(storedAgentStatus, explicitTitleAgentType)
      ? storedAgentStatus
      : undefined
  // A launch restores the accepted turn; only later agent evidence can finish another one.
  if (
    event.source === 'agent-task-complete' &&
    storedAgentStatus?.state === 'done' &&
    storedAgentStatus.observation?.origin === 'launch' &&
    agentSnapshotMatchesExplicitTitle(storedAgentStatus, explicitTitleAgentType) &&
    (!eventAgentStatusSnapshot ||
      eventAgentStatusSnapshot.stateStartedAt === storedAgentStatus.stateStartedAt)
  ) {
    recordAgentFinishDropped('resume-restatement', {
      workspaceId: worktreeId,
      paneKey: event.paneKey
    })
    return false
  }
  if (
    event.source === 'agent-task-complete' &&
    event.agentCompletionSource !== 'process-exit' &&
    !eventAgentStatusSnapshot &&
    hasFreshActiveHookStatus(storedAgentStatus, explicitTitleAgentType)
  ) {
    // Confirmed exit proves completion even when a title-only idle signal races behind active hook state.
    recordAgentFinishDropped('fresh-active-hook-status', {
      workspaceId: worktreeId,
      paneKey: event.paneKey
    })
    return false
  }
  // A dead process may never emit done; stale active hooks cannot label its completion prompt/state.
  const agentStatus =
    event.source === 'agent-task-complete'
      ? (eventAgentStatusSnapshot ??
        (event.agentCompletionSource === 'process-exit' && freshStoredAgentStatus?.state !== 'done'
          ? undefined
          : freshStoredAgentStatus))
      : undefined
  if (
    event.source === 'agent-task-complete' &&
    (isSupersededAgentCompletionSnapshot(storedAgentStatus, eventAgentStatusSnapshot) ||
      isAutoApprovedAntigravityPermission(
        agentStatus,
        event.paneKey ? state.agentLaunchConfigByPaneKey[event.paneKey] : undefined
      ))
  ) {
    recordAgentFinishDropped('superseded-snapshot', {
      workspaceId: worktreeId,
      paneKey: event.paneKey
    })
    return false
  }
  const agentNotificationStateStartedAt =
    eventAgentStatusSnapshot?.stateStartedAt ?? freshStoredAgentStatus?.stateStartedAt
  const agentTurnEndedAt =
    eventAgentStatusSnapshot?.turnEndedAt ?? freshStoredAgentStatus?.turnEndedAt
  const agentPtyId =
    event.ptyId ?? (event.paneKey ? getPtyIdForPaneKey(event.paneKey) : null) ?? undefined
  const turnState = completionTurnState(event, agentStatus)
  const readOrchestration = () =>
    event.paneKey === undefined ? undefined : canonicalOrchestrationForRow(state, event.paneKey)
  const botNews =
    event.source === 'agent-task-complete'
      ? { agentState: turnState, toolName: agentStatus?.toolName }
      : terminalBellBotSpawnedNews(state, event.paneKey, terminalTitle ?? undefined)
  const attentionDecision = resolveAgentAttention(
    {
      subject: { workspaceId: worktreeId, surfaceKey: event.paneKey },
      reason: event.source === 'agent-task-complete' ? 'agent-completion' : 'terminal-bell',
      settlesTurn: event.source === 'agent-task-complete',
      // Fresh accepted hooks can arrive before inactive-worktree PTY hydration; title/BEL-only completion still requires live surface evidence.
      hasFreshActivityEvidence: Boolean(agentStatus),
      coordinatorOnlyNews: () =>
        event.source === 'agent-task-complete' &&
        isCoordinatorOnlyNews(turnState, readOrchestration),
      botSpawnedNews: () =>
        isBotSpawnedNewsMuted(
          botNews,
          () =>
            readBotWorkspacePlace(state, worktreeId, {
              statuses: readRuntimeStatuses(),
              executionHostId: executionHostIdForNotificationOwner(
                resolveTerminalNotificationOwner(state, worktreeId, event)
              )
            }),
          readOrchestration
        )
    },
    createTerminalAttentionSurface(
      state,
      event.ownerWindowClosed === true ? { ownerWindowClosed: true } : undefined
    )
  )
  if (!attentionDecision.admitted) {
    if (event.source === 'agent-task-complete') {
      recordAgentFinishDropped(attentionDecision.cause, {
        workspaceId: worktreeId,
        paneKey: event.paneKey
      })
    }
    return false
  }
  if (event.source === 'agent-task-complete' && attentionDecision.unread === null) {
    recordAgentFinishDropped('viewed', { workspaceId: worktreeId, paneKey: event.paneKey })
  }

  // Desktop settings are applied in main after independent mobile delivery.

  const sound = readAgentAttentionNotificationSound(state.settings ?? {})
  // Reused pane keys must not expose a prior turn’s prompt without a fresh current snapshot.
  // Main classifies needs-input vs finished from these, so they follow the state the attention decision used.
  const agentSnapshot =
    event.source === 'agent-task-complete'
      ? agentTurnNotificationFields(agentStatus, turnState, explicitTitleAgentType)
      : {}
  const notificationId =
    event.source === 'agent-task-complete'
      ? buildAgentNotificationId({
          worktreeId,
          paneKey: event.paneKey,
          // Carry hook timing after PTY teardown so OS/unread events share the same dismissible identity.
          stateStartedAt: agentNotificationStateStartedAt
        })
      : null

  let requested = false
  const owner = resolveTerminalNotificationOwner(state, worktreeId, event)
  const executionHost = notificationExecutionHostForOwner(owner)
  const requestDelivery = (
    request: AgentAttentionDeliveryRequest,
    paired?: PairedLimitDeliver | null
  ): void => {
    requested = true
    const s = paired !== undefined ? useAppStore.getState() : state
    const o = paired !== undefined ? resolveTerminalNotificationOwner(s, worktreeId, event) : owner
    const host = paired !== undefined ? notificationExecutionHostForOwner(o) : executionHost
    deliverAgentAttentionNotification(
      {
        source: event.source,
        ...(notificationId ? { notificationId } : {}),
        worktreeId: request.workspaceId,
        workspaceExecutionHostId: notificationWorkspaceExecutionHostForOwner(o),
        ...(host ? { executionHost: host } : {}),
        paneKey: request.subjectKey ?? undefined,
        ...getNotificationWorkspaceLabels(s, request.workspaceId, terminalTitle ?? undefined),
        notificationSourceId: notificationSourceForOwner(o, s),
        terminalTitle: terminalTitle ?? undefined,
        isActiveWorktree: request.workspaceIsActive,
        agentStateStartedAt: agentNotificationStateStartedAt,
        agentTurnEndedAt,
        agentPtyId,
        ...agentSnapshot,
        ...(paired && {
          agentFailure: paired.failure,
          agentFailureReason: paired.reasonText,
          mobileDeliveredByHost: paired.mobileDeliveredByHost
        })
      },
      s === state ? sound : readAgentAttentionNotificationSound(s.settings ?? {}),
      event.onDispatchResult
    )
  }
  if (
    queryPairedTerminalLimit(
      owner?.runtimeEnvironmentId,
      event,
      {
        worktreeId,
        executionHost,
        paneKey: event.paneKey,
        agentState: turnState,
        agentStateStartedAt: agentNotificationStateStartedAt,
        agentTurnEndedAt,
        agentPtyId,
        ...agentSnapshot
      },
      attentionDecision,
      requestDelivery
    )
  ) {
    return true
  }

  // Why: per-worktree mute stops at the interruptions (OS banner, sound, mobile
  // push, tray dot); the unread writes above the delivery still run.
  const deliveryMuted = isWorktreeNotificationDeliveryMuted(state, worktreeId)
  applyAgentAttention(attentionDecision, {
    unread: state.markAgentAttentionUnread,
    requestDelivery: deliveryMuted ? () => {} : requestDelivery
  })
  return requested
}
