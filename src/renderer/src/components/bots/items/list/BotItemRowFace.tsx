import { useContext, useSyncExternalStore } from 'react'
import { parseBotAvatar } from '../../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../../shared/bot-types'
import { botFallback } from '../../../../../../shared/bots/avatars/bot-avatar-fallback'
import { BotAvatar, BotAvatarTile } from '../../avatars/BotAvatar'
import { DressedBotMascotTile } from '../../avatars/BotMascotBitmapTile'
import { wornBotOutfit } from '../../../../../../shared/bots/avatars/bot-avatar-outfit'
import {
  BotGroupFacePicturesContext,
  BotItemFaceFolded,
  type BotGroupFacePicture,
  type BotGroupFacePictures
} from '../../groups/bot-group-face-pictures'

const FACE_CLASS = 'size-4 rounded-full text-[9px]'
const NO_UPLOAD: BotGroupFacePicture = { subscribe: () => () => {}, read: () => null }

/** The row's bot in a group's merged list, beside its status glyph: item numbers repeat across bots. */
export function BotItemRowFace({ bot }: { bot: Bot }): React.JSX.Element {
  const pictures = useContext(BotGroupFacePicturesContext)
  return (
    <span className="flex h-5 shrink-0 items-center" title={bot.name}>
      {pictures ? (
        <BotPanelFace bot={bot} pictures={pictures} />
      ) : (
        <BotAvatar bot={bot} className={FACE_CLASS} />
      )}
    </span>
  )
}

/** A face whose uploaded picture the panel asks for, so rows mounting as the list scrolls read nothing;
 *  one in a folded row asks for nothing until it shows. */
function BotPanelFace({
  bot,
  pictures
}: {
  bot: Bot
  pictures: BotGroupFacePictures
}): React.JSX.Element {
  const parsed = parseBotAvatar(bot.avatar)
  const mascotId = parsed?.kind === 'mascot' ? parsed.id : null
  const folded = useContext(BotItemFaceFolded)
  const handle = parsed?.kind === 'upload' ? pictures.faceOf(bot, parsed.version) : NO_UPLOAD
  const picture = folded ? (handle.folded ?? handle) : handle
  const upload = useSyncExternalStore(picture.subscribe, picture.read, picture.read)
  if (mascotId) {
    return (
      <DressedBotMascotTile
        id={mascotId}
        color={bot.avatarColor}
        outfit={wornBotOutfit(bot.avatarOutfit)}
        className={FACE_CLASS}
      />
    )
  }
  return <BotAvatarTile src={upload} fallback={botFallback(bot)} className={FACE_CLASS} />
}
