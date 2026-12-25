import { botGroupRoom, type BotGroupMessage } from '../../shared/bots/bot-group'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotGroupRuntime } from './bot-group-runtime'
import { childSessions } from './workspace-stop-inventory'

/** Local owner only. Discover active operations independently of the visible page. */
export function workspaceActivity(groups: BotGroupRuntime, groupId: string, threadId?: string) {
  const pending: {
    messages: BotGroupMessage[]
    busy: boolean
    uncertain: boolean
    risk: string[]
  } = { messages: [], busy: false, uncertain: true, risk: [] }
  try {
    const room = botGroupRoom(groups.store.get(groupId), threadId)
    const { db } = groups.db
    const key = threadId ?? groupId
    const seats = groups.db.listGroupExecutionSeats(groupId).filter((s) => s.roomId === key)
    const host = getStructuredAgentSessionHost()
    const active = new Set<string>()
    const blocked = db.prepare(`SELECT 1 FROM bot_workspace_room_holds
      WHERE group_id=? AND room=? AND (bot='' OR bot=?)
      UNION ALL SELECT 1 FROM bot_workspace_restrictions WHERE group_id=? AND bot_id=? AND pending=1
      UNION ALL SELECT 1 FROM bot_workspace_restriction_tickets WHERE group_id=? AND bot_id=? AND pending=1
      UNION ALL SELECT 1 FROM bot_workspace_uncertain WHERE bot=?
      UNION ALL SELECT 1 FROM bot_group_workspace_stops WHERE bot_id=? AND pending=1`)
    const risk = room.members
      .filter((m) =>
        blocked.get(groupId, key, m.botId, groupId, m.botId, groupId, m.botId, m.botId, m.botId)
      )
      .map((m) => m.botId)
    let uncertain = false
    for (const seat of seats) {
      const ids = [seat.sessionId, ...childSessions(groups.db, [seat.sessionId])]
      if (!host) {
        uncertain = true
        continue
      }
      if (
        ids.some(
          (id) =>
            host.reads.hasLiveChild(id) || host.reads.agentStarting(id) || host.hasChildWorkOpen(id)
        )
      ) {
        active.add(seat.sessionId)
      }
    }
    const messages: BotGroupMessage[] = []
    const rows = db
      .prepare(`SELECT DISTINCT m.id FROM bot_group_messages m, json_each(m.record,'$.turns') t
      WHERE m.group_id=? AND coalesce(json_extract(m.record,'$.threadId'),'')=?
        AND json_extract(t.value,'$.sessionId') LIKE 'bot-group-member-workspace-%'
        AND (json_extract(t.value,'$.reply') IS NULL OR EXISTS (
          SELECT 1 FROM bot_group_worker_operations WHERE operation_id=json_extract(t.value,'$.operationId')))
        AND json_extract(t.value,'$.error') IS NULL
      ORDER BY m.sequence`)
      .all(groupId, threadId ?? '')
    for (const row of rows) {
      const message = groups.store.message(String(row.id))
      if (!message || message.groupId !== groupId || message.threadId !== threadId) {
        uncertain = true
        continue
      }
      const turns: BotGroupMessage['turns'][number][] = []
      for (const t of message.turns) {
        if (t.revoked || t.error || t.frozenItems || !t.workspaceMemberSessionId) {
          continue
        }
        const member = room.members.find(
          (m) => m.botId === t.botId && m.sessionId === t.workspaceMemberSessionId
        )
        if (
          !member ||
          (member.stoppedThroughSequence ?? 0) >= (message.rootSequence ?? message.sequence)
        ) {
          continue
        }
        const children = db
          .prepare(`WITH RECURSIVE branch(id) AS (SELECT ? UNION SELECT w.session_id FROM bot_group_workspace_workers w JOIN branch b ON w.parent_session_id=b.id) SELECT w.session_id FROM bot_group_workspace_workers w
          JOIN bot_group_worker_operations d USING(dispatch_id)
          WHERE w.parent_session_id IN (SELECT id FROM branch) AND d.operation_id=?`)
          .all(t.sessionId, t.operationId)
        for (const row of children) {
          const id = String(row.session_id)
          if (!id.startsWith('bot-workspace-worker-')) {
            uncertain = true
            continue
          }
          turns.push({ ...t, sessionId: id, reply: undefined, workspaceResumeAvailable: undefined })
        }
      }
      turns.push(
        ...message.turns.filter((t) => {
          if (t.revoked || t.error || t.reply || t.frozenItems) {
            return false
          }
          const member = room.members.find(
            (m) => m.botId === t.botId && m.sessionId === t.workspaceStopSeat
          )
          return (
            !!member &&
            (member.stoppedThroughSequence ?? 0) < (message.rootSequence ?? message.sequence)
          )
        })
      )
      if (turns.length) {
        messages.push({ ...message, turns })
      }
    }
    return { messages, busy: active.size > 0, uncertain, risk }
  } catch {
    return pending
  }
}
