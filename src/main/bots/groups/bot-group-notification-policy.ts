import { botGroupRoom, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupReplyMentions } from '#shared/bots/groups/bot-group-mentions'
import {
  hasActiveChildWork,
  resolveEffectiveMultiAgentNotificationMode,
  resolveMultiAgentNotificationDecision,
  type MultiAgentNotificationDecision,
  type MultiAgentNotificationMode
} from '#shared/notifications/multi-agent-notification-policy'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { BotGroupStore } from './bot-group-store'

type NotificationSettingsReader = {
  parts?: {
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
  store: Pick<BotGroupStore, 'pending' | 'roomMessages'>
  db?: Pick<OrchestrationDb, 'db' | 'isClosed'>
  runtime: NotificationSettingsReader
}

type BotGroupReplyNotificationCheckOptions = {
  excludeSessionId?: string
  wokenCount?: number
  isSessionWorking?: (sessionId: string) => boolean
}

const FENCED_CODE_BLOCK_RE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g

function stripFencedCodeBlocks(text: string): string {
  return text.replace(FENCED_CODE_BLOCK_RE, (match) => ' '.repeat(match.length))
}

export function effectiveGroupMultiAgentNotificationMode(
  runtime: NotificationSettingsReader,
  group: Pick<BotGroup, 'notificationMode'> | null | undefined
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
    groupOverride: group?.notificationMode
  })
}

function isHostSessionWorking(sessionId: string): boolean {
  const summary = getStructuredAgentSessionHost()?.readStatusSummary(sessionId)
  if (!summary) {
    return false
  }
  return (
    summary.status === 'working' ||
    hasActiveChildWork(summary.children, undefined, summary.backgroundTasks)
  )
}

function hasActiveGroupWorkerDispatches(
  db: Pick<OrchestrationDb, 'db' | 'isClosed'> | undefined,
  groupId: string,
  threadId: string | undefined
): boolean {
  if (!db || db.isClosed) {
    return false
  }
  try {
    const row = db.db
      .prepare(
        `SELECT 1 FROM bot_group_worker_operations w
           JOIN dispatch_contexts d ON d.id = w.dispatch_id
           JOIN bot_group_operations o ON o.operation_id = w.operation_id
           JOIN bot_group_messages m ON m.id = o.message_id
          WHERE m.group_id = ?
            AND coalesce(json_extract(m.record, '$.threadId'), '') = ?
            AND d.status IN ('pending', 'dispatched')
          LIMIT 1`
      )
      .get(groupId, threadId ?? '')
    return row !== undefined
  } catch {
    return false
  }
}

function hasUnansweredRemoteAsks(
  store: Pick<BotGroupStore, 'roomMessages'>,
  groupId: string,
  threadId: string | undefined
): boolean {
  try {
    const recent = store.roomMessages(groupId, threadId, 5)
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
  const checkWorking = options.isSessionWorking ?? isHostSessionWorking
  if (
    room.members.some(
      (member) => member.sessionId !== options.excludeSessionId && checkWorking(member.sessionId)
    )
  ) {
    return true
  }
  if (hasUnansweredRemoteAsks(groups.store, group.id, threadId)) {
    return true
  }
  return hasActiveGroupWorkerDispatches(groups.db, group.id, threadId)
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
  const effectiveMode = effectiveGroupMultiAgentNotificationMode(groups.runtime, group)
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

/** Synchronous heuristic for imminent @Name handoffs before handOffGroupMentions commits. */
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
  const mentions = botGroupReplyMentions(
    stripFencedCodeBlocks(replyText),
    room,
    bots,
    speaker.botId
  )
  return mentions.some(({ id }) => bots.some((bot) => bot.id === id && !bot.paused))
}
