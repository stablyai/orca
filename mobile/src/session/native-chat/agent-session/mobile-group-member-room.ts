// A group member's chat runs in its bot's home but is answered in its room, so the phone opens the room
// instead, as the desktop does (#56067). Revealing the member chat would add it to the bot's tabs.
import {
  findBotGroupRoomOfSession,
  isBotGroupMemberSession
} from '../../../../../src/shared/bots/bot-group'
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenFailure,
  type StructuredSessionOpenSource
} from '../../../../../src/shared/agent-session/view/open-structured-agent-session'
import { groupList } from '../../../bots/bot-group-operations'

export type MobileGroupRoomTarget = {
  kind: 'room'
  groupId: string
  threadId: string | undefined
}

/** The group member session an open names directly, or null when it names any other chat. */
export function groupMemberSessionOfSource(source: StructuredSessionOpenSource): string | null {
  const sessionId =
    source.kind === 'history'
      ? source.structuredSession.sessionId
      : source.kind === 'notification'
        ? source.sessionId
        : source.party.orcaSessionId
  return isBotGroupMemberSession(sessionId) ? sessionId : null
}

/** A member chat whose room could not be found; `room` lets a caller say why in the room's terms. */
export type MobileGroupRoomFailure = {
  kind: 'failed'
  failure: StructuredSessionOpenFailure
  room: true
}

/** Where a member session is answered, from the host's `bots.groups.list` reply. */
export function groupRoomOfMemberSession(
  reply: Awaited<ReturnType<typeof groupList.request>>,
  sessionId: string
): MobileGroupRoomTarget | MobileGroupRoomFailure {
  if (!reply.ok) {
    return { kind: 'failed', failure: structuredSessionOpenFailure(reply.error), room: true }
  }
  const room = findBotGroupRoomOfSession(groupList.interpret(reply).groups, sessionId)
  return room
    ? { kind: 'room', groupId: room.group.id, threadId: room.threadId }
    : { kind: 'failed', failure: { reason: 'gone', beforeEffects: true }, room: true }
}
