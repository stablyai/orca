import { cn } from '@/lib/class-names'
import { BotAvatarTileFrame } from './BotAvatarTileFrame'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotAvatarLook } from './bot-avatar-image'
import type { BotOnHost } from '@/lib/bot-hosts'
import { botFallback } from '../../../../../shared/bots/avatars/bot-avatar-fallback'
import {
  parseBotAvatar,
  type BotAvatarPose,
  type BotMascotId
} from '../../../../../shared/bot-avatar'
import { wornBotOutfit } from '../../../../../shared/bots/avatars/bot-avatar-outfit'
import type { BotOutfitArt, BotPictureSize } from './bot-mascot-look'
import {
  BotMascotBitmapTile,
  BotPictureGeneratingVeil,
  DressedBotMascotTile,
  OutfitArt
} from './BotMascotBitmapTile'
import { useBotPictureGenerating } from './avatar-generation-requests'

type BotAvatarBot = Pick<Bot, 'id' | 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'> & BotOnHost

function BotMascotAvatar({
  bot,
  id,
  size,
  className,
  style
}: {
  bot: BotAvatarBot
  id: BotMascotId
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  return (
    <DressedBotMascotTile
      id={id}
      color={bot.avatarColor}
      outfit={wornBotOutfit(bot.avatarOutfit)}
      size={size}
      generating={useBotPictureGenerating(bot)}
      className={cn('size-6 rounded-md', className)}
      style={style}
    />
  )
}

function BotCustomAvatar({
  bot,
  pose,
  size,
  className,
  style
}: {
  bot: BotAvatarBot
  pose?: BotAvatarPose | null
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  const look = useBotAvatarLook(bot, size, pose)
  return (
    <BotAvatarTile
      src={look.src}
      outfit={look.outfit}
      fallback={botFallback(bot)}
      className={className}
      style={style}
      generating={useBotPictureGenerating(bot)}
    />
  )
}

/** The bot's picture, else its emoji, else its initial; veiled with a spinner while a new one is being
 *  made for it, from a picker open or closed. */
export function BotAvatar({
  bot,
  pose,
  size,
  className,
  style
}: {
  bot: BotAvatarBot
  /** Supplied by live surfaces only. Historical messages and previews stay still. */
  pose?: BotAvatarPose | null
  /** 'large' for a picture over about 48 px, so an outfit draws its large art. */
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  const parsed = parseBotAvatar(bot.avatar)
  if (parsed?.kind === 'mascot') {
    return (
      <BotMascotAvatar bot={bot} id={parsed.id} size={size} className={className} style={style} />
    )
  }
  return <BotCustomAvatar bot={bot} pose={pose} size={size} className={className} style={style} />
}

/** A bot on another computer, by the avatar its mail carried: its mascot or emoji, else its initial
 *  (an upload stays on that computer). */
export function CarriedBotAvatar({
  name,
  avatar,
  className
}: {
  name: string
  avatar: string | null
  className?: string
}): React.JSX.Element {
  const parsed = parseBotAvatar(avatar)
  if (parsed?.kind === 'mascot') {
    return (
      <BotMascotBitmapTile
        id={parsed.id}
        color={null}
        className={cn('size-6 rounded-md', className)}
      />
    )
  }
  return <BotAvatarTile src={null} fallback={botFallback({ name, avatar })} className={className} />
}

/** The tile itself, for a picture not yet saved to a bot (the New bot dialog); `outfit` draws over it. */
export function BotAvatarTile({
  src,
  fallback,
  outfit,
  className,
  style,
  generating = false
}: {
  src: string | null
  fallback: React.ReactNode
  outfit?: BotOutfitArt | null
  className?: string
  style?: React.CSSProperties
  /** A new picture is being made: a light veil with a spinner, the current face still showing. */
  generating?: boolean
}): React.JSX.Element {
  return (
    <BotAvatarTileFrame src={src} fallback={fallback} className={className} style={style}>
      {src && outfit ? <OutfitArt art={outfit} /> : null}
      {generating ? <BotPictureGeneratingVeil /> : null}
    </BotAvatarTileFrame>
  )
}
