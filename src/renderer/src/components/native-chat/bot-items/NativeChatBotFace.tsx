// The bot's face in the column left of what it says, across from the owner's mark: as large, as far from
// its side's edge, and level with the top of what it stands beside.
import type { ReactNode } from 'react'
import { BotAvatarTile } from '@/components/bots/avatars/BotAvatar'
import type { BotChatIdentity } from '@/components/bots/chats/use-bot-chat-identity'

export function NativeChatBotFace({ bot }: { bot: BotChatIdentity }): React.JSX.Element {
  return (
    <span data-native-chat-bot-face="" role="img" aria-label={bot.name}>
      <BotAvatarTile
        src={bot.src}
        outfit={bot.outfit}
        fallback={bot.fallback}
        className="size-full text-sm"
      />
    </span>
  )
}

/** One line of the bot's with its face; the line sits level with the face's middle. */
export function NativeChatBotFaceLine({
  bot,
  children
}: {
  bot: BotChatIdentity | null | undefined
  children: ReactNode
}): React.JSX.Element {
  return (
    <div data-native-chat-bot-face-line="" className="relative">
      {bot ? <NativeChatBotFace bot={bot} /> : null}
      {children}
    </div>
  )
}
