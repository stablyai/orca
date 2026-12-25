import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotGroupMember } from '../../shared/bots/bot-group'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
export async function retireExecutions(
  groups: BotGroupRuntime,
  groupId: string,
  members: readonly BotGroupMember[]
) {
  const seats = (groups.db?.listGroupExecutionSeats?.(groupId) ?? []).filter((row) =>
    members.some((member) => row.member === member.sessionId)
  )
  if (!seats.length) {
    return []
  }
  const { childSessions, roomHold, releaseRoom } = await import('./workspace-stop-inventory')
  const { stopWorkspaceSessions } = await import('./bot-workspace-stop')
  const { requireStructuredHost } = await import('./hosts/bot-structured-host')
  const host = await requireStructuredHost(groups.runtime)
  const tickets: string[] = []
  const scopes = new Map<string, [string, string]>()
  for (const s of seats) {
    scopes.set(JSON.stringify([s.roomId, s.botId]), [s.roomId, s.botId])
  }
  for (const [room, bot] of scopes.values()) {
    const ids = seats
      .filter((row) => row.roomId === room && row.botId === bot)
      .map((row) => row.sessionId)
    const ticket = roomHold(groups.db, groupId, room, bot)
    const tree = [...ids, ...childSessions(groups.db, ids)]
    await stopWorkspaceSessions(host, tree, `bot-group-stop:${groupId}`, groups.db, ticket)
    if (childSessions(groups.db, ids).some((id) => !tree.includes(id))) {
      throw new BotFailureError('groupWorkspaceStopUnknown')
    }
    tickets.push(ticket)
  }
  for (const ticket of tickets) {
    releaseRoom(groups.db, ticket)
  }
  return seats.map((s) => ({ botId: s.botId, sessionId: s.sessionId }))
}
