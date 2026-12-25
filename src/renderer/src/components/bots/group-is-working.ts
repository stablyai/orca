import {
  WORKSPACE_SESSION,
  type BotGroup,
  type BotGroupMessage
} from '../../../../shared/bots/bot-group'
type WorkingSession = {
  isWorking: boolean
  key?: {
    sessionId: string
    groupId: string
    threadId?: string | null
    botId: string
    seat: string
  }
}

export function groupIsWorking(
  group: Pick<BotGroup, 'id' | 'members'> | undefined | null,
  threadId: string | undefined,
  messages: readonly BotGroupMessage[],
  sessions: ReadonlyMap<string, WorkingSession>
) {
  if (!group) {
    return false
  }
  const seats = new Map(group.members.map((m) => [m.botId, m.sessionId]))
  if (group.members.some((m) => sessions.get(m.sessionId)?.isWorking)) {
    return true
  }
  // A scoped reader may outlive the transcript page that supplied its turn.
  for (const [id, session] of sessions) {
    if (!session.isWorking || !id.startsWith(WORKSPACE_SESSION) || !session.key) {
      continue
    }
    const { key } = session
    if (
      key?.sessionId === id &&
      key.groupId === group.id &&
      (key.threadId ?? undefined) === threadId &&
      seats.get(key.botId) === key.seat
    ) {
      return true
    }
  }
  return messages.some(
    (message) =>
      message.groupId === group.id &&
      message.threadId === threadId &&
      message.turns.some(
        (turn) =>
          !turn.revoked &&
          !turn.frozenItems &&
          turn.sessionId.startsWith(WORKSPACE_SESSION) &&
          !!(turn.workspaceStopSeat ?? turn.workspaceMemberSessionId) &&
          seats.get(turn.botId) === (turn.workspaceStopSeat ?? turn.workspaceMemberSessionId) &&
          sessions.get(turn.sessionId)?.isWorking
      )
  )
}
