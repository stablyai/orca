// Push phone attention from the execution host so headless sessions need no desktop relay. Desktop retains presentation and marks local delivery to avoid duplicate pushes.
// Read labels synchronously at the raising commit so alerts cannot outlive prompts; edge ids dedupe delivery and address retirement.
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import {
  chatNotificationRequests,
  type ThreadNotification
} from '#shared/notifications/thread-snooze'
import {
  agentSessionAttentionAssistantMessage,
  agentSessionAttentionKey,
  agentSessionQuestionAttentionKey,
  agentSessionAttentionNews,
  structuredAttentionOrigin,
  type StructuredAttentionState,
  type AgentSessionAttentionEdge
} from '#shared/agent-session/view/agent-session-attention'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { isCoordinatorOnlyChatNews } from '#shared/orchestration/workers/dispatched-worker-attention'
import {
  botSpawnedChatNews,
  isBotSpawnedNewsMuted,
  type BotWorkspacePlace
} from '#shared/bots/work/bot-spawned-agent-mute'
import type {
  MultiAgentNotificationModeOverride,
  NotificationDispatchRequest,
  NotificationSettings
} from '#shared/notifications/notification-settings-types'
import {
  hasActiveChildWork,
  resolveEffectiveMultiAgentNotificationMode,
  resolveMultiAgentNotificationDecision
} from '#shared/notifications/multi-agent-notification-policy'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isNotificationSourceEnabled } from '#shared/notifications/notification-source-gate'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botGroupRoomPaneKey } from '#shared/bots/chats/bot-notification-pane-keys'
import { isBotGroupMemberSession, type BotGroup } from '#shared/bots/groups/bot-group'
import {
  buildNotificationOptions,
  notificationNeedsSlackReplyCheck
} from '../../../notifications/notification-options'
import type { MobileNotificationDispatchEvent } from '#shared/notifications/mobile-notification-events'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type { Bot } from '#shared/bot-types'
import { isBotAttentionSilenced } from '#shared/bot-notifications'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { agentSessionPendingQuestionFields } from '#shared/notifications/agent-turn-notification-fields'
import { createStructuredQuestionAttention } from './structured-agent-session-question-attention'

type StructuredAttentionWorkspaceLabels = { repoLabel?: string; worktreeLabel?: string }

export type BotGroupRoomOfSession = {
  group: Pick<BotGroup, 'id' | 'folderWorkspaceId' | 'notificationMode'>
  threadId: string | undefined
}

type StructuredAttentionMobileDeliveryDeps = {
  isFinishSnoozed?: (paneKey: string, news: ThreadNotification) => boolean
  readNotificationSettings: () => NotificationSettings | undefined
  /** In-memory metadata only: a lookup that could wait would let the alert outlive its prompt. */
  readWorkspaceLabels: (scope: AgentSessionExecutionLocation) => StructuredAttentionWorkspaceLabels
  /** In-memory only, like the labels: the Filters hide it with "Notify About Hidden Workspaces" off, or its bot's switch is off. */
  isMuted: (
    scope: AgentSessionExecutionLocation,
    news: NonNullable<ReturnType<typeof agentSessionAttentionNews>>
  ) => boolean
  /** The dispatch context the session's chat row carries, by that row's pane key. */
  readOrchestration: (paneKey: string) => AgentStatusOrchestrationContext | undefined
  /** Where the session's workspace sits among bots; absent leaves bot-spawned muting off. */
  readBotWorkspacePlace?: (scope: AgentSessionExecutionLocation) => BotWorkspacePlace
  /** The group room a member session talks in; null for any other session. */
  readBotGroupRoom?: (sessionId: string) => BotGroupRoomOfSession | null
  /** Optional per-bot multi-agent notification override for this workspace's bot. */
  readBotNotificationMode?: (workspaceId: string) => MultiAgentNotificationModeOverride | undefined
  /** Whether a group discussion or coordinator's child workers still have active follow-up work. */
  hasActiveMultiAgentWork?: (args: {
    sessionId: string
    scope: AgentSessionExecutionLocation
    groupRoom: BotGroupRoomOfSession | null
    lastAssistantMessage?: string
  }) => boolean
  /** O(1) check for whether a workspace is a bot's home, so quiet bot markers never push to phones. */
  isBotHome?: (workspaceId: string) => boolean
  /** Whether the session's work belongs to this host's owner; absent treats every session as the owner's. */
  isOwnerSession?: (sessionId: string) => boolean
  /** Whether the session answers a Slack thread; its replies are written in Slack's markup. */
  repliesInSlack?: (sessionId: string) => boolean
  dispatch: (
    event: MobileNotificationDispatchEvent,
    retry?: (scope: AgentSessionExecutionLocation) => void
  ) => void
  /** Withdraws a notification this host delivered; a no-op for one it never sent. */
  reconcile: (state: StructuredAttentionState) => void
  reconcileQuestion?: (
    scope: AgentSessionExecutionLocation,
    sessionId: string,
    questionId: string | null
  ) => void
  now?: () => number
}

export type StructuredAttentionMobileDelivery = {
  deliver: (edge: AgentSessionAttentionEdge, summary: AgentSessionStatusSummary | undefined) => void
  reconcile: (state: StructuredAttentionState) => void
} & ReturnType<typeof createStructuredQuestionAttention>

/** Read display labels from persisted host metadata without disk/Git lookups. */
export function readStructuredAttentionWorkspaceLabels(
  store: Pick<RuntimeStore, 'getRepo' | 'getWorktreeMeta' | 'getFolderWorkspaces'>,
  scope: AgentSessionExecutionLocation
): StructuredAttentionWorkspaceLabels {
  const folderScope = parseWorkspaceKey(scope.workspaceId)
  if (folderScope?.type === 'folder') {
    const folder = store
      .getFolderWorkspaces()
      .find((item) => item.id === folderScope.folderWorkspaceId)
    return folder ? { worktreeLabel: folder.name } : {}
  }
  const repo = store.getRepo(getRepoIdFromWorktreeId(scope.workspaceId))
  const worktreeLabel = store.getWorktreeMeta(scope.workspaceId)?.displayName
  return {
    ...(repo?.displayName ? { repoLabel: repo.displayName } : {}),
    ...(worktreeLabel ? { worktreeLabel } : {})
  }
}

/** Muted when the Filters hide its workspace with "Notify About Hidden Workspaces" off, or when its
 *  bot's switch for that news is off (a bot run that couldn't finish is a failed turn in the bot's home). */
export function isStructuredAttentionMuted(
  deps: {
    isWorkspaceMuted: (workspaceId: string) => boolean
    bots: () => readonly Pick<Bot, 'folderWorkspaceId' | 'notifications'>[]
  },
  scope: AgentSessionExecutionLocation,
  news: NonNullable<ReturnType<typeof agentSessionAttentionNews>>
): boolean {
  return (
    deps.isWorkspaceMuted(scope.workspaceId) ||
    isBotAttentionSilenced(deps.bots(), scope.workspaceId, news)
  )
}

function readLabels(
  deps: StructuredAttentionMobileDeliveryDeps,
  scope: AgentSessionExecutionLocation
): StructuredAttentionWorkspaceLabels {
  try {
    return deps.readWorkspaceLabels(scope)
  } catch {
    // A label is presentation: without one the alert still goes out, worded generically.
    return {}
  }
}

// A member runs in its bot's home but is answered in its room, so a tap opens the room.
// Phones have no thread rooms yet: a thread member's tap keeps opening its own chat.
function readBotGroupRoomSafe(
  deps: StructuredAttentionMobileDeliveryDeps,
  sessionId: string
): BotGroupRoomOfSession | null {
  try {
    return deps.readBotGroupRoom?.(sessionId) ?? null
  } catch {
    return null
  }
}

function tapDestination(
  room: BotGroupRoomOfSession | null,
  scope: AgentSessionExecutionLocation,
  paneKey: string
): { worktreeId: string; paneKey: string } {
  return room && !room.threadId
    ? {
        worktreeId: folderWorkspaceKey(room.group.folderWorkspaceId),
        paneKey: botGroupRoomPaneKey(room.group.id)
      }
    : { worktreeId: scope.workspaceId, paneKey }
}

function chatThreadNotification(
  edge: AgentSessionAttentionEdge,
  summary: AgentSessionStatusSummary | undefined,
  news: NonNullable<ReturnType<typeof agentSessionAttentionNews>>,
  readOrchestration: () => AgentStatusOrchestrationContext | undefined
): ThreadNotification {
  const requests = chatNotificationRequests(edge, summary)
  return {
    state: news.agentState,
    outcome: news.outcome,
    sentAt: summary?.personSentAt,
    requests,
    dispatch: requests?.length ? readOrchestration()?.dispatchId : undefined,
    faultAt:
      edge.type === 'completion'
        ? (edge.completion.requestSettledAt ?? edge.completion.completedAt)
        : undefined
  }
}

function shouldSuppressMobileMultiAgentCompletion(args: {
  deps: StructuredAttentionMobileDeliveryDeps
  settings: NotificationSettings | undefined
  edge: AgentSessionAttentionEdge
  news: NonNullable<ReturnType<typeof agentSessionAttentionNews>>
  summary: AgentSessionStatusSummary | undefined
  questionId: string | undefined
  scope: AgentSessionExecutionLocation
  sessionId: string
  groupRoom: BotGroupRoomOfSession | null
  lastAssistantMessage: string | undefined
}): boolean {
  const isNeedsUserInput =
    Boolean(args.questionId) ||
    args.edge.type === 'prompt' ||
    args.news.agentState === 'blocked' ||
    (args.edge.type === 'completion' && args.edge.completion.awaitingUser === true)
  if (isNeedsUserInput) {
    return false
  }
  const effectiveMode = resolveEffectiveMultiAgentNotificationMode({
    globalMode: args.settings?.multiAgentNotificationMode,
    groupOverride: args.groupRoom?.group.notificationMode,
    botOverride: args.groupRoom
      ? undefined
      : args.deps.readBotNotificationMode?.(args.scope.workspaceId)
  })
  if (effectiveMode === 'progress') {
    return false
  }
  const hasActiveWork =
    hasActiveChildWork(args.summary?.children, undefined, args.summary?.backgroundTasks) ||
    args.deps.hasActiveMultiAgentWork?.({
      sessionId: args.sessionId,
      scope: args.scope,
      groupRoom: args.groupRoom,
      lastAssistantMessage: args.lastAssistantMessage
    }) === true
  return !resolveMultiAgentNotificationDecision({
    mode: effectiveMode,
    eventKind: hasActiveWork
      ? args.groupRoom
        ? 'inter-agent-reply'
        : 'intermediate-subtask-turn'
      : 'final-completion',
    hasActiveFollowUpWork: hasActiveWork
  }).shouldNotify
}

export function createStructuredAttentionMobileDelivery(
  deps: StructuredAttentionMobileDeliveryDeps
): StructuredAttentionMobileDelivery {
  const delivery = {
    deliver: (
      edge: AgentSessionAttentionEdge,
      summary: AgentSessionStatusSummary | undefined,
      questionId?: string
    ): void => {
      const news = agentSessionAttentionNews(edge)
      if (!news) {
        return
      }
      const { scope, sessionId } = edge.type === 'prompt' ? edge.prompt : edge.completion
      if (deps.isOwnerSession && !deps.isOwnerSession(sessionId)) {
        return
      }
      // The host has no window tab id; the phone matches this session-derived key to the chat.
      const paneKey = chatPaneKey(sessionId)
      const readOrchestration = () => deps.readOrchestration(paneKey)
      if (
        deps.isFinishSnoozed?.(
          paneKey,
          chatThreadNotification(edge, summary, news, readOrchestration)
        )
      ) {
        return
      }
      const groupRoom = readBotGroupRoomSafe(deps, sessionId)
      const roomWorkspaceId = groupRoom && folderWorkspaceKey(groupRoom.group.folderWorkspaceId)
      if (
        deps.isMuted(scope, news) ||
        // A member's news belongs to its room, whose own mute silences it too.
        (roomWorkspaceId && deps.isMuted({ ...scope, workspaceId: roomWorkspaceId }, news)) ||
        isCoordinatorOnlyChatNews(edge, news.agentState, readOrchestration)
      ) {
        return
      }
      const isBotSession =
        groupRoom !== null ||
        isBotGroupMemberSession(sessionId) ||
        deps.isBotHome?.(scope.workspaceId) === true
      const lastAssistantMessage = agentSessionAttentionAssistantMessage(
        edge,
        summary?.lastAssistantMessage
      )
      if (
        isBotSession &&
        edge.type === 'completion' &&
        news.agentState === 'done' &&
        news.outcome === 'success' &&
        lastAssistantMessage &&
        isQuietBotResult(lastAssistantMessage)
      ) {
        return
      }
      if (
        groupRoom === null &&
        isBotSpawnedNewsMuted(
          botSpawnedChatNews(edge, news.agentState),
          () => deps.readBotWorkspacePlace?.(scope) ?? null,
          readOrchestration
        )
      ) {
        return
      }
      const settings = deps.readNotificationSettings()!
      if (
        shouldSuppressMobileMultiAgentCompletion({
          deps,
          settings,
          edge,
          news,
          summary,
          questionId,
          scope,
          sessionId,
          groupRoom,
          lastAssistantMessage
        })
      ) {
        return
      }
      const attentionKey = questionId
        ? agentSessionQuestionAttentionKey(scope, sessionId, questionId)
        : agentSessionAttentionKey(edge)
      const request: NotificationDispatchRequest = {
        source: 'agent-task-complete',
        surface: 'agent-session',
        worktreeId: scope.workspaceId,
        ...readLabels(deps, scope),
        agentState: news.agentState,
        ...(news.outcome ? { agentTurnOutcome: news.outcome } : {}),
        ...(edge.type === 'completion' && edge.completion.failure
          ? { agentFailure: edge.completion.failure }
          : {}),
        ...(summary ? { agentType: summary.agent } : {}),
        ...(summary?.latestPrompt ? { agentPrompt: summary.latestPrompt } : {}),
        ...(!questionId && news.agentState === 'blocked'
          ? agentSessionPendingQuestionFields(summary)
          : {}),
        ...(lastAssistantMessage ? { agentLastAssistantMessage: lastAssistantMessage } : {}),
        ...(isBotSession ? { agentBotSession: true as const } : {})
      }
      const { title, body } = questionId
        ? { title: 'Orca', body: 'An agent needs your attention. Open Orca to view.' }
        : buildNotificationOptions(
            notificationNeedsSlackReplyCheck(request) && deps.repliesInSlack?.(sessionId)
              ? { ...request, agentRepliesInSlack: true }
              : request,
            getRuntimeDesktopSurface().translateNotification
          )
      // Apply the desktop fan-out preferences to phone delivery too.
      const desktopAllowed = isNotificationSourceEnabled(
        settings,
        'agent-task-complete',
        news.agentState
      )
      const origin = questionId ? undefined : structuredAttentionOrigin(edge)
      const event: MobileNotificationDispatchEvent = {
        type: 'notification',
        emittedAt: (deps.now ?? Date.now)(),
        source: 'agent-task-complete',
        ...(!desktopAllowed ? { desktopAllowed: false } : {}),
        title,
        body,
        ...tapDestination(groupRoom, scope, paneKey),
        notificationId: attentionKey,
        attentionKey,
        ...(origin ? { structuredOrigin: origin } : {}),
        agentState: news.agentState
      }
      deps.dispatch(
        event,
        questionId && edge.type === 'prompt'
          ? (scope) =>
              delivery.deliver(
                { type: 'prompt', prompt: { ...edge.prompt, scope } },
                undefined,
                questionId
              )
          : undefined
      )
    },
    reconcile: deps.reconcile
  }
  return {
    ...delivery,
    ...createStructuredQuestionAttention({
      deliver: delivery.deliver,
      reconcile: (scope, sessionId, questionId) =>
        deps.reconcileQuestion?.(scope, sessionId, questionId),
      now: deps.now ?? Date.now
    })
  }
}
