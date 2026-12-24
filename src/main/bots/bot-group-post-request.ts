// The request a member serves when it posts of its own accord, so a person's Stop ends those posts
// and whoever they would wake, as it ends the member's replies.
import { botGroupRequestSequence } from '../../shared/bots/bot-group-schema'
import { InvalidArgumentError } from '../runtime/rpc/core'
import type { BotGroupRuntime } from './bot-group-runtime'

export type BotGroupPostRequest = { sessionId: string; sequence: number }

const PAGE = 40

/** The newest request the member's room gave it; a member that was given none may not post. */
export function groupPostRequest(groups: BotGroupRuntime, sessionId: string): BotGroupPostRequest {
  const found = groups.store.memberOf(sessionId)
  let before: number | undefined
  while (found) {
    const page = groups.store.roomMessages(found.group.id, found.threadId, PAGE, before)
    const asked = page.findLast((message) =>
      message.turns.some((turn) => turn.sessionId === sessionId)
    )
    if (asked) {
      return { sessionId, sequence: botGroupRequestSequence(asked) }
    }
    if (page.length < PAGE) {
      break
    }
    before = page[0]?.sequence
  }
  throw new InvalidArgumentError('Only a bot answering in this group can post in it.')
}

export function assertGroupPostRequest(
  groups: BotGroupRuntime,
  { sessionId, sequence }: BotGroupPostRequest
): void {
  const member = groups.store.memberOf(sessionId)?.member
  if (!member || (member.stoppedThroughSequence ?? 0) >= sequence) {
    throw new InvalidArgumentError('The request this post belongs to was stopped.')
  }
  const bot = groups.runtime.bots.list().find((entry) => entry.id === member.botId)
  if (!bot || bot.paused) {
    throw new InvalidArgumentError('A paused bot can’t post.')
  }
}
