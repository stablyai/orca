// The native sessions behind a group's seats: one per bot in each room.
import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotGroupMember, BotGroupThread } from '#shared/bots/groups/bot-group'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { keptAgentMayStillRun } from '../../native-chat/agent-session-wire/termination/structured-agent-session-kept-agent-stop'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { startBotSession } from '../chats/bot-chat-session'
import { botOfSession } from '../chats/bot-session-tabs'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { NewBotGroupSeatPermissions } from '../workspaces/bot-home-permission-sync'
import { closeMemberChat, closeMemberChatWithOutcome } from '../chats/bot-mail-chat'

const THREAD_CLOSE_START_END_MS = 5_000

/** One background native session per bot; if any fails to start, the others close. */
export async function startMembers(
  groups: BotGroupRuntime,
  bots: readonly Bot[],
  permissions: NewBotGroupSeatPermissions
): Promise<BotGroupMember[]> {
  const started = await Promise.allSettled(
    bots.map(async (bot) => {
      const sessionId = await startBotSession(groups.runtime, bot, {
        sessionId: `bot-group-member-${randomUUID()}`,
        background: true
      })
      permissions.record(bot, sessionId)
      return { botId: bot.id, sessionId }
    })
  )
  const members = started.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const failed = started.find((result) => result.status === 'rejected')
  if (failed) {
    await closeSessions(groups, members)
    throw failed.reason
  }
  return members
}

export const closeSessions = async (
  groups: BotGroupRuntime,
  sessions: readonly BotGroupMember[]
) => {
  // Settled, so one session that will not close never leaves the others open.
  await Promise.allSettled(sessions.map((member) => closeMemberChat(groups.runtime, member)))
}

/** Closes every current member session of a deleted thread, plus any former session still open.
 *  Throws `groupThreadCloseFailed` when any session's exit is unproven so deletion stays retryable. */
export const closeThreadSessions = async (
  groups: BotGroupRuntime,
  thread: Pick<BotGroupThread, 'members' | 'formerSessionIds'>
): Promise<void> => {
  const memberIds = new Set(thread.members.map((member) => member.sessionId))
  const formerIds = (thread.formerSessionIds ?? []).filter((id) => !memberIds.has(id))
  if (thread.members.length === 0 && formerIds.length === 0) {
    return
  }
  // Install the chat host first so botOfSession and liveness checks see cold former sessions too.
  await groups.runtime.parts.chatHost?.ensureStructuredAgentSessionHost().catch(() => undefined)
  const host = getStructuredAgentSessionHost()
  const records = groups.runtime.parts.bots?.records

  const isGoneFromHost = (sessionId: string): boolean =>
    host !== null &&
    typeof host.hasSession === 'function' &&
    !host.deps.store.getConversation(sessionId) &&
    !host.deps.store.getRecord(sessionId) &&
    !host.hasSession(sessionId) &&
    !host.reads?.agentStarting?.(sessionId) &&
    !host.reads?.startWindingDown?.(sessionId)

  const proveChildClosed = async (
    sessionId: string
  ): Promise<{ stopped: boolean; reason?: string }> => {
    const closed = await closeStructuredAgentSessionChild(sessionId, {
      evictedBy: 'bot-group-member-close',
      runtime: groups.runtime,
      skipBotHandover: true
    })
    if (closed.stopped) {
      return closed
    }
    if (closed.whenStartEnds) {
      const settled = await withTimeout(closed.whenStartEnds, THREAD_CLOSE_START_END_MS, false)
      return settled ? { ...closed, stopped: true } : { ...closed, stopped: false }
    }
    return closed
  }

  const memberTasks = thread.members.map(
    async (member): Promise<{ stopped: boolean; reason?: string }> => {
      if (isGoneFromHost(member.sessionId)) {
        return { stopped: true }
      }
      return closeMemberChatWithOutcome(groups.runtime, member, {
        awaitStartEndMs: THREAD_CLOSE_START_END_MS
      })
    }
  )

  const formerTasks = formerIds.map(
    async (sessionId): Promise<{ stopped: boolean; reason?: string }> => {
      if (!host) {
        return {
          stopped: false,
          reason: 'The structured agent-session host is not installed; former session not checked.'
        }
      }
      if (isGoneFromHost(sessionId)) {
        return { stopped: true }
      }
      const bot = records ? botOfSession(records, sessionId, host) : null
      if (bot) {
        return closeMemberChatWithOutcome(
          groups.runtime,
          { botId: bot.id, sessionId },
          { awaitStartEndMs: THREAD_CLOSE_START_END_MS }
        )
      }
      if (
        host.hasSession?.(sessionId) ||
        host.reads?.agentStarting?.(sessionId) ||
        host.reads?.startWindingDown?.(sessionId) ||
        host.tabs?.isSessionTabVisible?.(sessionId) ||
        keptAgentMayStillRun(host.deps.store.getRecord(sessionId))
      ) {
        return proveChildClosed(sessionId)
      }
      return { stopped: true }
    }
  )

  const results = await Promise.allSettled([...memberTasks, ...formerTasks])
  const unproven = results.some((result) => result.status === 'rejected' || !result.value.stopped)
  if (unproven) {
    for (const result of results) {
      if (result.status === 'rejected') {
        console.warn('[bot-groups] closing a thread member chat failed', result.reason)
      } else if (!result.value.stopped) {
        console.warn('[bot-groups] thread member chat exit was not proven:', result.value.reason)
      }
    }
    throw new BotFailureError('groupThreadCloseFailed')
  }
}
