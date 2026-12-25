import { MessageCircleQuestion } from 'lucide-react'
import { BotAvatarTile } from '../bots/avatars/BotAvatar'

/** The card's 20 px slot: a tile with the glyph of what it is, since no one is pictured as its author. */
export function InboxAvatar(): React.JSX.Element {
  return (
    <BotAvatarTile
      src={null}
      fallback={<MessageCircleQuestion className="size-3 text-muted-foreground" />}
      className="size-5 rounded"
    />
  )
}
