import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { botGroupRoom, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupPendingReplyMentions } from '#shared/bots/groups/bot-group-mentions'
import {
  hasActiveChildWork,
  hasActiveOrchestratedWorkersForParent,
  resolveEffectiveMultiAgentNotificationMode,
  resolveMultiAgentNotificationDecision,
  type MultiAgentNotificationDecision,
  type MultiAgentNotificationMode,
  type MultiAgentNotificationModeOverride
} from '#shared/notifications/multi-agent-notification-policy'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotGroupStore } from './bot-group-store'

type NotificationSettingsReader = {
  parts?: {
    bots?: {
      agentOrchestrationByPaneKey?: () =>
        | Record<string, AgentStatusOrchestrationContext>
        | undefined
      records?: {
        list?: () => readonly {
          id: string
          notifications?: { multiAgentMode?: MultiAgentNotificationModeOverride }
        }[]
      }
    }
    host?: {
      requireStore?: () => {
        getSettings?: () => {
          notifications?: { multiAgentNotificationMode?: MultiAgentNotificationMode }
        }
      }
    }
  }
}

export type BotGroupNotificationCheckContext = {
  store: Pick<BotGroupStore, 'pending' | 'roomMessages'> &
    Partial<Pick<BotGroupStore, 'hasUnansweredRemoteAsks'>>
  runtime: NotificationSettingsReader
}

export type BotGroupReplyNotificationCheckOptions = {
  excludeSessionId?: string
  replyingBotId?: string
  replyingBotOverride?: MultiAgentNotificationModeOverride
  wokenCount?: number
  isSessionWorking?: (sessionId: string) => boolean
  hasSessionActiveChildWork?: (sessionId: string) => boolean
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}

export function readReplyingBotNotificationMode(
  runtime: NotificationSettingsReader,
  group: BotGroup | null | undefined,
  threadId: string | undefined,
  options: { replyingBotId?: string; sessionId?: string }
): MultiAgentNotificationModeOverride | undefined {
  let botId = options.replyingBotId
  if (!botId && group && options.sessionId) {
    const room = threadId ? botGroupRoom(group, threadId) : group
    botId = room.members.find((member) => member.sessionId === options.sessionId)?.botId
  }
  if (!botId) {
    return undefined
  }
  try {
    return runtime.parts?.bots?.records?.list?.().find((bot) => bot.id === botId)?.notifications
      ?.multiAgentMode
  } catch {
    return undefined
  }
}

export function effectiveGroupMultiAgentNotificationMode(
  runtime: NotificationSettingsReader,
  group: Pick<BotGroup, 'notificationMode'> | null | undefined,
  replyingBotOverride?: MultiAgentNotificationModeOverride
): MultiAgentNotificationMode {
  let globalMode: unknown
  try {
    globalMode = runtime.parts?.host?.requireStore?.()?.getSettings?.()
      ?.notifications?.multiAgentNotificationMode
  } catch {
    globalMode = undefined
  }
  return resolveEffectiveMultiAgentNotificationMode({
    globalMode,
    groupOverride: group?.notificationMode,
    botOverride: replyingBotOverride
  })
}

function isHostSessionLeadWorking(sessionId: string): boolean {
  const summary = getStructuredAgentSessionHost()?.readStatusSummary(sessionId)
  return summary?.status === 'working'
}

function isHostSessionChildWorkActive(sessionId: string): boolean {
  const summary = getStructuredAgentSessionHost()?.readStatusSummary(sessionId)
  if (!summary) {
    return false
  }
  return hasActiveChildWork(summary.children, undefined, summary.backgroundTasks)
}

function hasUnansweredRemoteAsks(
  store: BotGroupNotificationCheckContext['store'],
  groupId: string,
  threadId: string | undefined
): boolean {
  try {
    if (store.hasUnansweredRemoteAsks) {
      return store.hasUnansweredRemoteAsks(groupId, threadId)
    }
    const recent = store.roomMessages(groupId, threadId, 40)
    return recent.some((message) =>
      message.remoteAsks?.some(
        (ask) =>
          (ask.state === 'sending' || ask.state === 'sent') &&
          !ask.reply &&
          !ask.stopped &&
          !ask.error
      )
    )
  } catch {
    return false
  }
}

export function botGroupRoomHasActiveWork(
  groups: BotGroupNotificationCheckContext,
  group: BotGroup,
  threadId: string | undefined,
  options: BotGroupReplyNotificationCheckOptions = {}
): boolean {
  if ((options.wokenCount ?? 0) > 0) {
    return true
  }
  const pendingTurns = groups.store.pending()
  if (
    pendingTurns.some(
      ({ message, turn }) =>
        message.groupId === group.id &&
        message.threadId === threadId &&
        turn.sessionId !== options.excludeSessionId
    )
  ) {
    return true
  }
  const room = threadId ? botGroupRoom(group, threadId) : group
  const checkLeadWorking = options.isSessionWorking ?? isHostSessionLeadWorking
  const checkChildWork = options.hasSessionActiveChildWork ?? isHostSessionChildWorkActive
  // Exclude only the replying member's ended lead turn; its own active child subtasks still block.
  for (const member of room.members) {
    if (checkChildWork(member.sessionId)) {
      return true
    }
    if (member.sessionId !== options.excludeSessionId && checkLeadWorking(member.sessionId)) {
      return true
    }
  }
  if (hasUnansweredRemoteAsks(groups.store, group.id, threadId)) {
    return true
  }
  const contexts =
    options.orchestrationContexts ?? groups.runtime.parts?.bots?.agentOrchestrationByPaneKey?.()
  return hasActiveOrchestratedWorkersForParent(contexts, {
    paneKeys: room.members.map((member) => chatPaneKey(member.sessionId))
  })
}

export function shouldMarkGroupUnreadOnReply(
  groups: BotGroupNotificationCheckContext,
  group: BotGroup,
  threadId: string | undefined,
  options: BotGroupReplyNotificationCheckOptions = {}
): {
  effectiveMode: MultiAgentNotificationMode
  hasActiveWork: boolean
  shouldMarkUnread: boolean
  decision: MultiAgentNotificationDecision
} {
  const botOverride =
    options.replyingBotOverride ??
    readReplyingBotNotificationMode(groups.runtime, group, threadId, {
      replyingBotId: options.replyingBotId,
      sessionId: options.excludeSessionId
    })
  const effectiveMode = effectiveGroupMultiAgentNotificationMode(groups.runtime, group, botOverride)
  if (effectiveMode === 'progress') {
    const decision = resolveMultiAgentNotificationDecision({
      mode: effectiveMode,
      eventKind: 'final-completion',
      hasActiveFollowUpWork: false
    })
    return {
      effectiveMode,
      hasActiveWork: false,
      shouldMarkUnread: decision.shouldMarkUnread,
      decision
    }
  }
  const hasActiveWork = botGroupRoomHasActiveWork(groups, group, threadId, options)
  const decision = resolveMultiAgentNotificationDecision({
    mode: effectiveMode,
    eventKind: hasActiveWork ? 'inter-agent-reply' : 'final-completion',
    hasActiveFollowUpWork: hasActiveWork
  })
  return {
    effectiveMode,
    hasActiveWork,
    shouldMarkUnread: decision.shouldMarkUnread,
    decision
  }
}

/** Synchronous check for imminent @Name handoffs using the same markdown prose rules as `handOffGroupMentions`. */
export function botGroupReplyHasActiveMentionHandoff(
  group: BotGroup,
  threadId: string | undefined,
  bots: readonly { id: string; name: string; paused?: boolean }[],
  speakerSessionId: string,
  replyText: string | undefined
): boolean {
  if (!replyText) {
    return false
  }
  const room = threadId ? botGroupRoom(group, threadId) : group
  const speaker = room.members.find((member) => member.sessionId === speakerSessionId)
  if (!speaker) {
    return false
  }
  const mentions = botGroupPendingReplyMentions(replyText, room, bots, speaker.botId)
  return mentions.some(({ id }) => bots.some((bot) => bot.id === id && !bot.paused))
}
