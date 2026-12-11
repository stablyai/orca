import type { BotGroup, BotGroupMember } from '../../shared/bots/bot-group'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** Membership is already gone: readers of these sessions lose their exact commands now, whether
 *  or not the conversation is loaded, without waiting on the best-effort close. */
export function publishMembershipRevocation(members: readonly BotGroupMember[]): void {
  // No installed host means no structured readers to tell.
  const host = getStructuredAgentSessionHost()
  for (const { sessionId } of members) {
    host?.publishBackgroundTasks(sessionId)
  }
}

/** Each room remembers the sessions that left it, so its Session History rows still open it. */
export function withFormerSessions(previous: BotGroup, next: BotGroup): BotGroup {
  type Room = Pick<BotGroup, 'members' | 'formerSessionIds'>
  const remember = <T extends Room>(room: T, before: Room | undefined): T => {
    const left = (before?.members ?? [])
      .map((member) => member.sessionId)
      .filter((sessionId) => !room.members.some((member) => member.sessionId === sessionId))
    return left.length === 0
      ? room
      : { ...room, formerSessionIds: [...(room.formerSessionIds ?? []), ...left] }
  }
  return {
    ...remember(next, previous),
    ...(next.threads && {
      threads: next.threads.map((thread) =>
        remember(
          thread,
          previous.threads?.find((entry) => entry.id === thread.id)
        )
      )
    })
  }
}
