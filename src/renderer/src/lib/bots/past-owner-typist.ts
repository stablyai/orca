import type { Bot } from '#shared/bot-types'
import type { PersonTypist } from '#shared/agent-session/journal/agent-journal-typed-by'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'

/** Who typed a message at the bot's own computer before the bot got a new owner. `computer`: what that computer
 *  is called in this window, unless the bot has moved since. */
export function pastOwnerTypist(
  bot: Pick<Bot, 'pastOwners'> | null | undefined,
  { typedAtHost, timestamp }: Pick<NativeChatMessage, 'typedAtHost' | 'timestamp'>,
  computer: string | undefined
): PersonTypist | undefined {
  const past =
    typedAtHost && timestamp !== null
      ? bot?.pastOwners?.find(({ until }) => timestamp <= until)
      : undefined
  return (
    past && {
      name: past.name,
      accountId: past.accountId,
      own: false,
      computer: past.computer ?? computer
    }
  )
}
