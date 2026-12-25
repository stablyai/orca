import { childSessions, roomHold, releaseRoom, risk } from './workspace-stop-inventory'
import {
  neverOpenedWorkspace,
  stopWorkspaceSession,
  stopWorkspaceSessions
} from './bot-workspace-stop'
import { botGroupRemoteKey, botGroupRoom } from '../../shared/bots/bot-group'
import { structuredAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { requireStructuredHost } from './bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { recordTurnError, stoppedGroupQueuedMessage } from './bot-group-stopped-turn'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

/** The cutoff and the cancels are one room operation, so a send at the new revision cannot start
 *  a turn that a late cancel then stops. */
export function stopBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  botId?: string,
  threadId?: string
) {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const group = groups.store.get(groupId)
    const previous = botGroupRoom(group, threadId)
    const sequence = groups.store.roomMessages(groupId, threadId, 1)[0]?.sequence ?? 0
    const stopping = (member: { botId: string }) => !botId || member.botId === botId
    const members = previous.members.map((member) =>
      stopping(member) ? { ...member, stoppedThroughSequence: sequence } : member
    )
    // Remote members can't be stopped from here: their unanswered asks only say so.
    for (const message of groups.store.roomMessages(groupId, threadId, 40)) {
      const stops = (ask: NonNullable<typeof message.remoteAsks>[number]) =>
        !ask.reply && !ask.stopped && stopping({ botId: botGroupRemoteKey(ask) })
      if (message.remoteAsks?.some(stops)) {
        groups.store.update({
          ...message,
          remoteAsks: message.remoteAsks.map((ask) =>
            stops(ask) ? { ...ask, stopped: true as const } : ask
          )
        })
      }
    }
    const ticket = roomHold(groups.db, groupId, threadId ?? groupId, botId)
    groups.store.put({
      ...group,
      revision: group.revision + 1,
      ...(threadId
        ? {
            threads: group.threads?.map((thread) =>
              thread.id === threadId ? { ...thread, members } : thread
            )
          }
        : { members })
    })
    groups.changed(group.id)
    const host = await requireStructuredHost(groups.runtime).catch(() => {
      throw risk(groups.db, ticket)
    })
    const originals = previous.members.filter(stopping)
    const seats = groups.db
      .listGroupExecutionSeats(groupId)
      .filter((row) => row.roomId === (threadId ?? groupId) && stopping(row))
    const executions = seats.filter((row) => !neverOpenedWorkspace(host, groups.db, row.sessionId))
    const workerIds = seats.length
      ? childSessions(
          groups.db,
          seats.map((row) => row.sessionId)
        )
      : []
    const workerStops = stopWorkspaceSessions(
      host,
      workerIds,
      `bot-group-stop:${groupId}`,
      groups.db,
      ticket
    ).then(
      () => true,
      () => false
    )
    const stopped = [...originals, ...executions]
    const attempts = await Promise.allSettled(
      stopped.map(async ({ sessionId }, index) => {
        if (index >= originals.length) {
          const confirmed = await stopWorkspaceSession(
            host,
            sessionId,
            `bot-group-stop:${groupId}`,
            { conn: groups.db, ticket }
          )
          if (!confirmed) {
            throw new BotFailureError('groupWorkspaceStopUnknown')
          }
          return confirmed
        }
        return host.cancel(
          { callerKey: `bot-group-stop:${groupId}` },
          {
            envelope: {
              sessionId,
              clientOperationId: mintAgentSessionOperationId(Date.now()),
              expectedRuntimeFence:
                host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.cancel',
                sessionId,
                fields: {}
              })
            }
          }
        )
      })
    )
    const queuedSessionIds = stopped
      .filter(
        ({ sessionId }, index) => index < originals.length || host.deps.store.getRecord(sessionId)
      )
      .map(({ sessionId }) => sessionId)
    await returnStoppedQueuedCards(groups, host, queuedSessionIds, group.id)
    const remainingQueued = await remainingWaitingQueuedCards(
      host,
      executions.map((s) => s.sessionId).filter((id) => host.deps.store.getRecord(id))
    )
    if (
      !(await workerStops) ||
      remainingQueued.length > 0 ||
      groups.db
        .listGroupExecutionSeats(groupId)
        .some(
          (s) =>
            s.roomId === (threadId ?? groupId) &&
            stopping(s) &&
            !seats.some((old) => old.sessionId === s.sessionId)
        ) ||
      [...executions.map((s) => s.sessionId), ...workerIds].some(
        (id) =>
          host.reads.hasLiveChild(id) || host.reads.agentStarting(id) || host.hasChildWorkOpen(id)
      ) ||
      groups.db.db
        .prepare('SELECT 1 FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=0')
        .get(ticket) ||
      attempts.some((a) => a.status === 'rejected' || !a.value.ok) ||
      childSessions(
        groups.db,
        seats.map((x) => x.sessionId)
      ).some((id) => !workerIds.includes(id))
    ) {
      throw risk(groups.db, ticket)
    }
    groups.db.db.exec('SAVEPOINT release_workspace_room')
    try {
      releaseRoom(groups.db, ticket)
      if (
        seats.some(
          (s) => !executions.includes(s) && !neverOpenedWorkspace(host, groups.db, s.sessionId)
        )
      ) {
        throw risk(groups.db, ticket)
      }
      groups.db.db.exec('RELEASE release_workspace_room')
    } catch (error) {
      groups.db.db.exec('ROLLBACK TO release_workspace_room; RELEASE release_workspace_room')
      throw error
    }
    const cancelled = attempts.map((result) => {
      if (result.status === 'rejected') {
        throw result.reason
      }
      return result.value
    })
    if (executions.length && cancelled.some((result) => !result.ok)) {
      throw new Error('Some group sessions did not confirm Stop.')
    }
    return cancelled
  })
}

/** A queued card of a stopped turn returns as stopped, and its room turn reads not started: both at the Stop. */
export async function returnStoppedQueuedCards(
  groups: BotGroupRuntime,
  host: StructuredAgentSessionHost,
  sessionIds: readonly string[],
  groupId: string
): Promise<void> {
  let returned = false
  for (const sessionId of sessionIds) {
    const { journal } = await host.conversation(sessionId)
    const stopped = (await journal.queuedMessages.list()).flatMap((card) => {
      const message =
        card.state === 'waiting'
          ? stoppedGroupQueuedMessage(groups, sessionId, card.messageId)
          : undefined
      return message ? [{ message, operationId: card.messageId, command: card.body.command }] : []
    })
    if (stopped.length === 0) {
      continue
    }
    const { posts = [], commands = [] } = Object.groupBy(stopped, ({ command }) =>
      command ? 'commands' : 'posts'
    )
    await journal.queuedMessages.returnStopped(posts.map(({ operationId }) => operationId))
    await journal.queuedMessages.withdraw(commands.map(({ operationId }) => operationId))
    for (const { message, operationId } of stopped) {
      recordTurnError(groups, message.id, operationId, new BotFailureError('groupTurnInactive'))
    }
    returned = true
  }
  if (returned) {
    groups.changed(groupId)
  }
}

/** Read-only check of waiting queued cards still left in a session's native journal. */
export async function remainingWaitingQueuedCards(
  host: StructuredAgentSessionHost,
  sessionIds: readonly string[]
): Promise<{ sessionId: string; operationId: string }[]> {
  const remaining: { sessionId: string; operationId: string }[] = []
  for (const sessionId of sessionIds) {
    if (!host.deps.store.getRecord(sessionId)) {
      continue
    }
    const { journal } = await host.conversation(sessionId)
    for (const card of await journal.queuedMessages.list()) {
      if (card.state === 'waiting') {
        remaining.push({ sessionId, operationId: card.messageId })
      }
    }
  }
  return remaining
}
