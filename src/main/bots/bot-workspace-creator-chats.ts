// The bot chat each workspace under a bot's home was created by, from the `botOwner` this host stamped.
import type { Bot } from '../../shared/bot-types'
import type { WorkspaceBotOwner } from '../../shared/worktree/types'

export type WorkspaceBotOwnerOf = (worktreeId: string) => WorkspaceBotOwner | undefined

/** Each of these workspaces' creating chat, when the bot itself stamped one on it. */
export function workspaceCreatorChats(
  ownerOf: WorkspaceBotOwnerOf | undefined,
  bot: Pick<Bot, 'id'>,
  worktreeIds: Iterable<string>
): Map<string, string> {
  const chats = new Map<string, string>()
  for (const worktreeId of ownerOf ? worktreeIds : []) {
    const owner = ownerOf!(worktreeId)
    if (owner?.chatId && owner.botId === bot.id && owner.how === 'created' && !owner.released) {
      chats.set(worktreeId, owner.chatId)
    }
  }
  return chats
}
