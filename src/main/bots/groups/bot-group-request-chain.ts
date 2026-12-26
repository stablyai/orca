// A bot's own post can wake members in another thread, where a Stop of the room it came from would
// not reach them. Each such post names the members its request came through; stopping any ends it.
import type { BotGroupMessage } from '../../../shared/bots/groups/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'

type RequestLine = Pick<BotGroupMessage, 'id' | 'rootRequestId'>

/** The member sessions a line's request came through, oldest first; none for a person's post. */
export function groupRequestSessions(groups: BotGroupRuntime, line: RequestLine): string[] {
  return groups.store.message(line.rootRequestId ?? line.id)?.requestSessions ?? []
}

export function areGroupSessionsStopped(
  groups: BotGroupRuntime,
  sessions: readonly string[],
  sequence: number
): boolean {
  return sessions.some((sessionId) => {
    const member = groups.store.memberOf(sessionId)?.member
    // A member that left takes its Stops with it, so its requests end as its own turns do.
    return !member || (member.stoppedThroughSequence ?? 0) >= sequence
  })
}

/** Whether a Stop of a member the request came through ended it, wherever its turns are. */
export function isGroupRequestChainStopped(
  groups: BotGroupRuntime,
  line: RequestLine,
  sequence: number
): boolean {
  return areGroupSessionsStopped(groups, groupRequestSessions(groups, line), sequence)
}
