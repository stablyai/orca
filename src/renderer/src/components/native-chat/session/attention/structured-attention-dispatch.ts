/** Use host journal facts instead of PTY inference, sharing neutral unread/delivery policy; unknown outcomes and already-read prompts stay quiet. */
import {
  notificationExecutionHostForOwner,
  notificationWorkspaceExecutionHostForOwner,
  notificationSourceForOwner
} from '../../../../../../shared/notifications/notification-source'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { resolveNotificationTabOwner } from '@/attention/notification-subject-owner'
import type {
  AgentSessionPromptAttention,
  AgentSessionTurnCompletion
} from '../../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import {
  agentSessionAttentionKey,
  agentSessionAttentionNews,
  structuredAttentionOrigin,
  type AgentSessionAttentionEdge
} from '../../../../../../shared/agent-session/view/agent-session-attention'
import { applyAgentAttention, resolveAgentAttention } from '@/attention/agent-attention-policy'
import {
  deliverAgentAttentionNotification,
  readAgentAttentionNotificationSound
} from '@/attention/agent-attention-notification-delivery'
import { useAppStore } from '@/store'
import { noteWorktreeAgentActivity } from '@/store/slices/worktrees/session/worktree-agent-activity'
import { readBots } from '@/lib/bot-catalog'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { isOwnBotHome } from '../../../../../../shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/groups/bot-group'
import { isBotAttentionSilenced } from '../../../../../../shared/bot-notifications'
import { isQuietBotResult, quietBotResultText } from '../../../../../../shared/bot-quiet-result'
import { agentSessionPendingQuestionFields } from '../../../../../../shared/notifications/agent-turn-notification-fields'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { isWorktreeNotificationDeliveryMuted } from '@/attention/worktree-notification-mute'
import { isAgentNeedsInputAlert } from '../../../../../../shared/notifications/mobile-push-alert'
import { shouldDeferTabCompletionNotification } from '@/attention/tab-all-done-notification-gate'
import {
  clearDeferredTabCompletionForPane,
  hasDeferredPaneStartedNewTurn,
  retainDeferredTabCompletion
} from '@/attention/tab-deferred-completion-queue'
import { recordAgentFinishDropped } from '@/attention/agent-finish-drop-breadcrumb'
import { canonicalOrchestrationForRow } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { isCoordinatorOnlyChatNews } from '../../../../../../shared/orchestration/workers/dispatched-worker-attention'
import {
  botSpawnedChatNews,
  isBotSpawnedNewsMuted
} from '../../../../../../shared/bots/work/bot-spawned-agent-mute'
import {
  executionHostIdForNotificationOwner,
  readBotWorkspacePlace
} from '@/attention/bot-spawned-agent'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getNotificationWorkspaceLabels } from '@/attention/notification-workspace-labels'
import { createStructuredAttentionSurface } from './structured-attention-surface'
import { readStructuredPrompt, type StructuredPromptReads } from './structured-prompt-reads'
import { alertsOnViewedPrompts } from '../../../../../../shared/notifications/notification-source-gate'
import {
  botHomeOfSession,
  isSlackThreadSession,
  isTablessBotChatNews
} from './structured-attention-bot-context'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

export function dispatchStructuredTurnCompletionAttention(
  tab: StructuredTab,
  completion: AgentSessionTurnCompletion,
  subscriptionTarget?: RuntimeClientTarget,
  options?: { standIn?: boolean }
): void {
  dispatchStructuredAttention(
    tab,
    { type: 'completion', completion },
    subscriptionTarget,
    undefined,
    options
  )
}

export function dispatchStructuredPromptAttention(
  tab: StructuredTab,
  prompt: AgentSessionPromptAttention,
  subscriptionTarget?: RuntimeClientTarget,
  readFrontiers?: () => StructuredPromptReads,
  options?: { standIn?: boolean }
): void {
  dispatchStructuredAttention(
    tab,
    { type: 'prompt', prompt },
    subscriptionTarget,
    readFrontiers,
    options
  )
}

function dispatchStructuredAttention(
  tab: StructuredTab,
  edge: AgentSessionAttentionEdge,
  subscriptionTarget: RuntimeClientTarget | undefined,
  readFrontiers?: () => StructuredPromptReads,
  options?: { standIn?: boolean },
  isDeferredRetry = false
): boolean {
  // Host outcomes outrank stale row state; absent outcomes from older hosts remain unknown and quiet.
  const news = agentSessionAttentionNews(edge)
  if (!news) {
    return false
  }
  const sessionId = edge.type === 'prompt' ? edge.prompt.sessionId : edge.completion.sessionId
  // Recheck session ownership where the pane key is minted so old news cannot mark a rebound tab.
  if (sessionId !== tab.entityId) {
    return false
  }
  const origin = structuredAttentionOrigin(edge)
  const state = useAppStore.getState()
  const alertsWhileViewed = alertsOnViewedPrompts(state.settings?.notifications)
  const readPrompt = () => readStructuredPrompt(edge, origin, readFrontiers?.(), alertsWhileViewed)
  if (readPrompt().read) {
    return false
  }
  const bots = readBots()
  const botHome = botHomeOfSession(sessionId)
  const readExecutionHostId = () =>
    executionHostIdForNotificationOwner(resolveNotificationTabOwner(state, tab)) ??
    (subscriptionTarget?.kind === 'environment'
      ? toRuntimeExecutionHostId(subscriptionTarget.environmentId)
      : undefined)
  const botHostId = tab.executionHostId ?? readExecutionHostId()
  const matchedBot = findBotByWorkspace(bots, botHome ?? tab.worktreeId, botHostId)
  // Shared bots carry placeholder false switches; the teammate's own desktop settings decide.
  if (
    (!botHostId || !isSharedBotHost(botHostId)) &&
    isBotAttentionSilenced(bots, botHome ?? tab.worktreeId, news)
  ) {
    return false
  }
  const paneKey = chatPaneKey(tab.entityId)
  const attentionKey = agentSessionAttentionKey(edge)
  const surface = createStructuredAttentionSurface(state, options?.standIn ? tab : undefined)
  const readOrchestration = () => canonicalOrchestrationForRow(state, paneKey)
  const row = state.agentStatusByPaneKey.get(paneKey)
  const statusSummary = subscriptionTarget
    ? getStructuredAgentSessionStatusFeed(subscriptionTarget).getSnapshot().get(sessionId)
    : undefined
  const rawLastAssistantMessage = statusSummary?.lastAssistantMessage ?? row?.lastAssistantMessage
  const isBotSession = botHome !== null || isBotGroupMemberSession(sessionId) || matchedBot !== null
  if (
    isBotSession &&
    edge.type === 'completion' &&
    news.agentState === 'done' &&
    news.outcome === 'success' &&
    rawLastAssistantMessage &&
    isQuietBotResult(rawLastAssistantMessage)
  ) {
    return false
  }
  if (
    isDeferredRetry &&
    edge.type === 'completion' &&
    hasDeferredPaneStartedNewTurn(state, paneKey)
  ) {
    return false
  }
  if (
    shouldDeferTabCompletionNotification(state, {
      worktreeId: tab.worktreeId,
      paneKey,
      source: 'agent-task-complete',
      agentState: news.agentState
    })
  ) {
    retainDeferredTabCompletion({
      worktreeId: tab.worktreeId,
      paneKey,
      retry: () =>
        dispatchStructuredAttention(tab, edge, subscriptionTarget, readFrontiers, options, true)
    })
    recordAgentFinishDropped('tab-agents-still-working', { workspaceId: tab.worktreeId, paneKey })
    return false
  }
  const decision = resolveAgentAttention(
    {
      // Address the renderer tab’s workspace; host scope ids may name different remote workspaces.
      subject: { workspaceId: tab.worktreeId, surfaceKey: paneKey },
      reason: 'agent-completion',
      // A prompt earns unread like a settled turn, as the hook lane's blocked row does.
      settlesTurn: true,
      // Host journal edges prove fresh activity even without a rendered transcript; still require current tab ownership.
      hasFreshActivityEvidence: true,
      coordinatorOnlyNews: () =>
        isCoordinatorOnlyChatNews(edge, news.agentState, readOrchestration),
      // A bot group member is a bot itself, whatever room it talks in.
      botSpawnedNews: () =>
        botHome === null &&
        isBotSpawnedNewsMuted(
          botSpawnedChatNews(edge, news.agentState),
          () =>
            readBotWorkspacePlace(state, tab.worktreeId, {
              statuses: readRuntimeStatuses(),
              executionHostId: readExecutionHostId()
            }),
          readOrchestration
        ),
      chatListOnlyNews: () => isTablessBotChatNews(bots, tab, edge)
    },
    surface
  )
  if (!decision.admitted) {
    // A worker's finish raises no unread and a chat has no PTY, so stamp Recent here (#50660).
    // A remote or environment-owned worker is left to its owning host, as the PTY path skips remote mirrors.
    if (
      (decision.cause === 'coordinator-only-news' || decision.cause === 'bot-spawned-news') &&
      subscriptionTarget?.kind === 'local'
    ) {
      noteWorktreeAgentActivity(state, tab.worktreeId)
    }
    return false
  }
  if (
    edge.type === 'completion' &&
    !isAgentNeedsInputAlert('agent-task-complete', news.agentState)
  ) {
    clearDeferredTabCompletionForPane(paneKey)
  }
  // The viewer's own Home is "Home"; every other chat, a teammate's Home too, by the host's name.
  const tabLabel = isOwnBotHome(
    findBotByWorkspace(bots, tab.worktreeId, tab.executionHostId),
    tab.entityId
  )
    ? 'Home'
    : readStructuredChatTabName(tab, state)
  const sound = readAgentAttentionNotificationSound(state.settings ?? {})
  applyAgentAttention(decision, {
    // A prompt the user has already seen earns no unread marker, only its alert.
    unread: (unread) => {
      if (!readPrompt().viewed) {
        state.markAgentAttentionUnread(unread)
      }
    },
    requestDelivery: (request) => {
      // Unread writes can synchronously cause a genuine read before delivery.
      if (readPrompt().read) {
        return
      }
      // Per-worktree mute keeps the unread writes above but drops the interruption.
      const deliveryState = useAppStore.getState()
      if (
        isWorktreeNotificationDeliveryMuted(deliveryState, request.workspaceId) ||
        (botHome !== null && isWorktreeNotificationDeliveryMuted(deliveryState, botHome))
      ) {
        return
      }
      // The receiving subscription identifies the paired source even when tab ownership is ambiguous.
      const owner =
        subscriptionTarget?.kind === 'environment'
          ? { executionHostId: null, runtimeEnvironmentId: subscriptionTarget.environmentId }
          : resolveNotificationTabOwner(state, tab)
      const executionHost = notificationExecutionHostForOwner(owner)
      deliverAgentAttentionNotification(
        {
          source: 'agent-task-complete',
          surface: 'agent-session',
          // Shared phone/desktop ids let subject-based acknowledgment retire both notifications.
          notificationId: attentionKey,
          attentionKey,
          structuredOrigin: origin,
          // Local hosts already pushed their phones; paired servers and shared agents forward from this desktop.
          ...(subscriptionTarget?.kind === 'local' ? { mobileDeliveredByHost: true } : {}),
          ...(edge.type === 'prompt' &&
          alertsWhileViewed &&
          (readPrompt().viewed ||
            surface.isSurfaceViewed({ workspaceId: tab.worktreeId, surfaceKey: paneKey }))
            ? { viewedPrompt: true as const }
            : {}),
          worktreeId: request.workspaceId,
          workspaceExecutionHostId: notificationWorkspaceExecutionHostForOwner(owner),
          ...(executionHost ? { executionHost } : {}),
          paneKey: request.subjectKey ?? undefined,
          ...getNotificationWorkspaceLabels(state, request.workspaceId, tabLabel),
          notificationSourceId: notificationSourceForOwner(owner, state),
          terminalTitle: tabLabel,
          isActiveWorktree: request.workspaceIsActive,
          ...(row?.agentType ? { agentType: row.agentType } : {}),
          agentState: news.agentState,
          ...(news.outcome ? { agentTurnOutcome: news.outcome } : {}),
          ...(edge.type === 'completion' && edge.completion.failure
            ? { agentFailure: edge.completion.failure }
            : {}),
          ...(row?.prompt ? { agentPrompt: row.prompt } : {}),
          ...(news.agentState === 'blocked' && statusSummary
            ? agentSessionPendingQuestionFields(statusSummary)
            : {}),
          ...(rawLastAssistantMessage
            ? (() => {
                const text = isBotSession
                  ? quietBotResultText(rawLastAssistantMessage).trim()
                  : rawLastAssistantMessage
                return text ? { agentLastAssistantMessage: text } : {}
              })()
            : {}),
          ...(isBotSession ? { agentBotSession: true as const } : {}),
          ...(isSlackThreadSession(state, tab.worktreeId, sessionId)
            ? { agentRepliesInSlack: true as const }
            : {})
        },
        sound
      )
    }
  })
  return true
}
