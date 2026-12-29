// The request a member serves when it posts of its own accord, so a person's Stop ends those posts
// and whoever they would wake, as it ends the member's replies.
import { botGroupRequestSequence } from '#shared/bots/groups/bot-group-schema'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { areGroupSessionsStopped, groupRequestSessions } from './bot-group-request-chain'
import type { BotGroupRuntime } from './bot-group-runtime'
import { groupOperationTurn } from './bot-group-stopped-turn'

/** `sessions`: the members the request came through, the posting one last. */
export type BotGroupPostRequest = { sessions: string[]; sequence: number }

/** The request of the turn the member runs now, never one queued behind it. */
export async function groupPostRequest(
  groups: BotGroupRuntime,
  sessionId: string
): Promise<BotGroupPostRequest> {
  const operationId = await groups.captureLiveOperation(sessionId)
  const asked = operationId && groupOperationTurn(groups, sessionId, operationId)?.message
  if (!asked) {
    throw new InvalidArgumentError('Only a bot answering in this group can post in it.')
  }
  const through = groupRequestSessions(groups, asked).filter((session) => session !== sessionId)
  return { sessions: [...through, sessionId], sequence: botGroupRequestSequence(asked) }
}

export function assertGroupPostRequest(
  groups: BotGroupRuntime,
  { sessions, sequence }: BotGroupPostRequest
): void {
  const member = groups.store.memberOf(sessions.at(-1) ?? '')?.member
  if (!member || areGroupSessionsStopped(groups, sessions, sequence)) {
    throw new InvalidArgumentError('The request this post belongs to was stopped.')
  }
  const bot = groups.runtime.parts.bots.records.list().find((entry) => entry.id === member.botId)
  if (!bot || bot.paused) {
    throw new InvalidArgumentError('A paused bot can’t post.')
  }
}
