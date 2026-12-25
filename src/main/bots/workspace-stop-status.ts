import type { BotGroupRuntime } from './bot-group-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { remainingWaitingQueuedCards } from './bot-group-stop'
import { botGroupRoom } from '../../shared/bots/bot-group'

export type WorkspaceStopStatusReport = {
  groupId: string
  pending: boolean
  hostUnavailable: boolean
  tickets: {
    botId: string
    ticket: string
    instances: {
      sessionId: string
      operation: string
      confirmed: boolean
      live: boolean | null
    }[]
  }[]
  pendingStops: { sessionId: string; botId: string; ticket: string }[]
  unconfirmedInstances: string[]
  waitingCards: { sessionId: string; operationId: string }[]
  roomHolds: { room: string; botId: string; ticket: string }[]
  uncertainBots: { botId: string; ticket: string }[]
  receipt?: {
    operation: string
    status: string
    messageId: string
    groupId: string
    deliveredInGroup: boolean
  }
}

/** Zero-side-effect read-only inspection of ALL 4 risk tables and optional delivery receipt.
 * Strictly aligned with workspaceActivity; never calls cancel, never mutates DB, never clears locks. */
export async function inspectWorkspaceStopStatus(
  groups: BotGroupRuntime,
  groupId: string,
  threadId?: string,
  operationId?: string
): Promise<WorkspaceStopStatusReport> {
  const { db } = groups.db
  const host = getStructuredAgentSessionHost()
  const roomKey = threadId ?? groupId
  let roomBotIds: Set<string> | null = null
  try {
    const room = botGroupRoom(groups.store.get(groupId), threadId)
    roomBotIds = new Set(room.members.map((m) => m.botId))
  } catch {
    roomBotIds = null
  }
  const pendingRows = db
    .prepare(
      `SELECT bot_id, ticket FROM bot_workspace_restriction_tickets WHERE group_id=? AND pending=1
       UNION
       SELECT bot_id, ticket FROM bot_workspace_restrictions WHERE group_id=? AND pending=1
       ORDER BY bot_id, ticket`
    )
    .all(groupId, groupId)
  const tickets: WorkspaceStopStatusReport['tickets'] = []
  const unconfirmedSet = new Set<string>()
  const parentSessions: string[] = []
  for (const row of pendingRows) {
    const ticket = String(row.ticket)
    const botId = String(row.bot_id)
    const instances = db
      .prepare(
        'SELECT session, operation, confirmed FROM bot_workspace_stop_instances WHERE ticket=? ORDER BY session, operation'
      )
      .all(ticket)
      .map((inst) => {
        const sessionId = String(inst.session)
        const confirmed = Number(inst.confirmed) === 1
        if (!confirmed) {
          unconfirmedSet.add(sessionId)
        }
        return {
          sessionId,
          operation: String(inst.operation),
          confirmed,
          live: host
            ? host.reads.hasLiveChild(sessionId) ||
              host.reads.agentStarting(sessionId) ||
              host.hasChildWorkOpen(sessionId)
            : null
        }
      })
    for (const rev of db
      .prepare(
        'SELECT session_id FROM bot_workspace_revocations WHERE ticket=? ORDER BY session_id'
      )
      .all(ticket)) {
      parentSessions.push(String(rev.session_id))
    }
    tickets.push({ botId, ticket, instances })
  }
  const waitingCards = host
    ? await remainingWaitingQueuedCards(host, [...new Set(parentSessions)])
    : []
  const roomHolds = db
    .prepare('SELECT room, bot, ticket FROM bot_workspace_room_holds WHERE group_id=? AND room=?')
    .all(groupId, roomKey)
    .map((r) => ({ room: String(r.room), botId: String(r.bot), ticket: String(r.ticket) }))
  const pendingStops = db
    .prepare(
      'SELECT session_id, bot_id, ticket FROM bot_group_workspace_stops WHERE pending=1 ORDER BY bot_id, session_id'
    )
    .all()
    .map((r) => ({
      sessionId: String(r.session_id),
      botId: String(r.bot_id),
      ticket: String(r.ticket)
    }))
    .filter((r) => !roomBotIds || roomBotIds.has(r.botId))
  const uncertainBots = db
    .prepare('SELECT bot, ticket FROM bot_workspace_uncertain ORDER BY bot')
    .all()
    .map((r) => ({ botId: String(r.bot), ticket: String(r.ticket) }))
    .filter((r) => !roomBotIds || roomBotIds.has(r.botId))
  let receipt: WorkspaceStopStatusReport['receipt']
  if (operationId) {
    const rec = db
      .prepare(
        'SELECT operation, status, message, group_id FROM bot_workspace_receipts WHERE operation=? AND group_id=?'
      )
      .get(operationId, groupId)
    if (rec) {
      const msg = groups.store.operationMessage(operationId)
      const turn = msg?.turns.find((t) => t.operationId === operationId)
      receipt = {
        operation: String(rec.operation),
        status: String(rec.status),
        messageId: String(rec.message),
        groupId: String(rec.group_id),
        deliveredInGroup: Boolean(turn?.reply)
      }
    }
  }
  const hostUnavailable = !host
  return {
    groupId,
    hostUnavailable,
    pending:
      hostUnavailable ||
      tickets.length > 0 ||
      roomHolds.length > 0 ||
      pendingStops.length > 0 ||
      uncertainBots.length > 0 ||
      waitingCards.length > 0,
    tickets,
    pendingStops,
    unconfirmedInstances: [...unconfirmedSet].sort(),
    waitingCards,
    roomHolds,
    uncertainBots,
    ...(receipt ? { receipt } : {})
  }
}
