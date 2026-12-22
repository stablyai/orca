import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotAvatarTileFrame } from './BotAvatarTileFrame'
import type { Bot } from '../../../../shared/bot-types'
import { readBotUploadSrc, useBotAvatarLook } from './bot-avatar-image'
import {
  botPictureOverlaySrc,
  botPictureSourceKey,
  type BotPictureFailedRead,
  type BotPictureFreshRead
} from './bot-picture-overlay-src'
import type { BotOnHost } from '@/lib/bot-hosts'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import { parseBotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { wornBotOutfit } from '../../../../shared/bots/bot-avatar-outfit'
import type { BotOutfitArt, BotPictureSize } from './bot-mascot-look'
import {
  BotMascotBitmapTile,
  BotPictureGeneratingVeil,
  DressedBotMascotTile,
  OutfitArt
} from './BotMascotBitmapTile'
import { useBotPictureGenerating } from './avatar-generation-requests'
import { useNativeChatDisclosure } from '../native-chat/messages/disclosure/native-chat-disclosure-store'

type BotAvatarBot = Pick<Bot, 'id' | 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'> & BotOnHost

function BotMascotAvatar({
  bot,
  id,
  size,
  className,
  style,
  enlargeKey,
  disclosureId
}: {
  bot: BotAvatarBot
  id: BotMascotId
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
  enlargeKey?: string
  disclosureId?: string
}): React.JSX.Element {
  const tile = (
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
  if (!enlargeKey) {
    return tile
  }
  return (
    <BotAvatarEnlargeable
      bot={bot}
      enlargeKey={enlargeKey}
      disclosureId={disclosureId}
      tile={tile}
      overlay={
        <div className="flex justify-center">
          <DressedBotMascotTile
            key={`${bot.hostId}:${bot.id}:${id}:${bot.avatarColor ?? ''}:${bot.avatarOutfit ?? ''}`}
            id={id}
            color={bot.avatarColor}
            outfit={wornBotOutfit(bot.avatarOutfit)}
            size="large"
            className="size-[min(60vh,26rem,calc(90vw_-_3rem),calc(100vw_-_5rem))] rounded-xl"
          />
        </div>
      }
    />
  )
}

function BotCustomAvatar({
  bot,
  size,
  className,
  style,
  enlargeKey,
  disclosureId
}: {
  bot: BotAvatarBot
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
  enlargeKey?: string
  disclosureId?: string
}): React.JSX.Element {
  const look = useBotAvatarLook(bot, size)
  const tile = (
    <BotAvatarTile
      src={look.src}
      outfit={look.outfit}
      fallback={botFallback(bot)}
      className={className}
      style={style}
      generating={useBotPictureGenerating(bot)}
    />
  )
  if (!enlargeKey) {
    return tile
  }
  return (
    <BotAvatarEnlargeable
      bot={bot}
      enlargeKey={enlargeKey}
      disclosureId={disclosureId}
      tile={tile}
      overlay={<BotPictureOverlay bot={bot} shownSrc={look.held ? null : look.src} />}
    />
  )
}

/** The enlarged picture: a bot row's or chat mark's click opens it. Esc, the backdrop and the close
 *  button all close it (the shared dialog), and closing returns focus to this avatar's button (or,
 *  when that trigger is hidden/inert, to the fold toggle around it). Its
 *  open state lives in the chat disclosure store under the caller's slot key plus this bot, so a
 *  row replaced by a bot-update fold (or virtualized away) remounts with the dialog still open. */
function BotAvatarEnlargeable({
  bot,
  enlargeKey,
  disclosureId,
  tile,
  overlay
}: {
  bot: Pick<Bot, 'name'> & { id?: Bot['id'] }
  enlargeKey: string
  /** The sender this avatar stands for, when the caller knows it (a chat sender): two carried
   *  senders can share a name, so their dialogs key by this, not by bot id or name. */
  disclosureId?: string
  tile: React.ReactNode
  overlay: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { open, setOpen } = useNativeChatDisclosure(
    `bot-avatar:${enlargeKey}:${disclosureId || bot.id || bot.name}`,
    false
  )
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={t('bots.avatar.enlarge', "{{name}}'s avatar, click to enlarge", {
          name: bot.name
        })}
        className="shrink-0 cursor-zoom-in rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(event) => {
          event.stopPropagation()
          setOpen(true)
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {tile}
      </button>
      {/* The portaled dialog still bubbles React clicks to the row or mark around the avatar
          (the backdrop is a sibling of the content), so stop clicks here around the whole dialog. */}
      <span
        className="contents"
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            aria-describedby={undefined}
            className="w-auto max-w-[min(90vw,34rem)]"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const trigger = triggerRef.current
              // A hidden or inert trigger (a closed fold's dialog host) cannot take focus; its fold toggle can.
              const operable =
                trigger && !trigger.closest('[inert]') && !trigger.closest('[hidden]')
              const target = operable
                ? trigger
                : trigger
                    ?.closest('[data-native-chat-bot-fold]')
                    ?.querySelector<HTMLElement>('[data-native-chat-bot-fold-toggle]')
              target?.focus({ preventScroll: true })
            }}
          >
            <DialogTitle className="mr-8">{bot.name}</DialogTitle>
            {overlay}
          </DialogContent>
        </Dialog>
      </span>
    </>
  )
}

/** The overlay's picture, read fresh on open so it is the original upload, never the tile scaled up;
 *  when that original is missing or fails to load, the tile's own picture stays at tile size with a
 *  note, else the large initial (an emoji avatar shows its emoji, with no missing-picture note). */
function BotPictureOverlay({
  bot,
  shownSrc
}: {
  bot: BotAvatarBot
  shownSrc: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const parsed = parseBotAvatar(bot.avatar)
  const version = parsed?.kind === 'upload' ? parsed.version : null
  const { hostId, id } = bot
  // Keyed by bot and upload version: a bot or version change while mounted clears the old read at
  // once (the selector ignores it) and reads the new source fresh.
  const key = botPictureSourceKey(hostId, id, version)
  const [fresh, setFresh] = useState<BotPictureFreshRead | null>(null)
  const [failed, setFailed] = useState<readonly BotPictureFailedRead[]>([])
  useEffect(() => {
    setFresh(null)
    setFailed([])
    if (!version) {
      return
    }
    let live = true
    void readBotUploadSrc({ hostId, id }, version).then((src) => {
      if (live) {
        setFresh({ key, src: src ?? null })
      }
    })
    return () => {
      live = false
    }
  }, [hostId, id, version, key])
  const showSrc = botPictureOverlaySrc({ key, fresh, shownSrc, failed })
  const rememberFailed = (src: string | null) => {
    if (!src) {
      return
    }
    setFailed((prev) =>
      prev.some((failure) => failure.key === key && failure.src === src)
        ? prev
        : [...prev, { key, src }]
    )
  }
  const settled = fresh?.key === key ? fresh : null
  const preservedTile = Boolean(settled && showSrc && showSrc !== settled.src)
  if (showSrc && !preservedTile) {
    return (
      <div className="flex justify-center">
        <img
          src={showSrc}
          alt={bot.name}
          draggable={false}
          onError={() => rememberFailed(showSrc)}
          className="max-h-[65vh] w-auto max-w-full object-contain"
        />
      </div>
    )
  }
  if (showSrc) {
    return (
      <div className="flex flex-col items-center gap-3">
        <img
          src={showSrc}
          alt={bot.name}
          draggable={false}
          onError={() => rememberFailed(showSrc)}
          className="size-40 rounded-xl object-cover"
        />
        <p className="text-sm text-muted-foreground">
          {t('bots.avatar.originalUnavailable', 'Original picture unavailable')}
        </p>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center gap-3">
      <BotAvatarTile
        src={null}
        fallback={botFallback(bot)}
        className="size-40 rounded-xl text-6xl"
      />
      {parsed?.kind === 'emoji' ? null : (
        <p className="text-sm text-muted-foreground">
          {t('bots.avatar.noPicture', 'No picture available')}
        </p>
      )}
    </div>
  )
}

/** The bot's picture, else its emoji, else its initial; veiled with a spinner while a new one is being
 *  made for it, from a picker open or closed. */
export function BotAvatar({
  bot,
  size,
  className,
  style,
  enlargeKey,
  disclosureId
}: {
  bot: BotAvatarBot
  /** 'large' for a picture over about 48 px, so an outfit draws its large art. */
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
  /** Display surfaces only (a chat mark, a sidebar row): a click enlarges the picture, kept open
   *  under this slot key when the row remounts. */
  enlargeKey?: string
  /** The sender this avatar stands for, keying its dialog when it is not the bot's own id. */
  disclosureId?: string
}): React.JSX.Element {
  const parsed = parseBotAvatar(bot.avatar)
  if (parsed?.kind === 'mascot') {
    return (
      <BotMascotAvatar
        bot={bot}
        id={parsed.id}
        size={size}
        className={className}
        style={style}
        enlargeKey={enlargeKey}
        disclosureId={disclosureId}
      />
    )
  }
  return (
    <BotCustomAvatar
      bot={bot}
      size={size}
      className={className}
      style={style}
      enlargeKey={enlargeKey}
      disclosureId={disclosureId}
    />
  )
}

/** A bot on another computer, by the avatar its mail carried: its mascot or emoji, else its initial
 *  (an upload stays on that computer). */
export function CarriedBotAvatar({
  name,
  avatar,
  address,
  className,
  enlargeKey,
  disclosureId
}: {
  name: string
  avatar: string | null
  /** The sender's address as its mail carried it: two senders can share a name, so a carried
   *  avatar's dialog keys by address unless the caller gives a fuller disclosureId. */
  address?: string | null
  className?: string
  enlargeKey?: string
  disclosureId?: string
}): React.JSX.Element {
  const parsed = parseBotAvatar(avatar)
  const tile =
    parsed?.kind === 'mascot' ? (
      <BotMascotBitmapTile
        id={parsed.id}
        color={null}
        className={cn('size-6 rounded-md', className)}
      />
    ) : (
      <BotAvatarTile src={null} fallback={botFallback({ name, avatar })} className={className} />
    )
  if (!enlargeKey || !parsed || parsed.kind === 'upload') {
    return tile
  }
  return (
    <BotAvatarEnlargeable
      bot={{ name }}
      enlargeKey={enlargeKey}
      disclosureId={disclosureId || address || undefined}
      tile={tile}
      overlay={
        <div className="flex justify-center">
          {parsed.kind === 'mascot' ? (
            <DressedBotMascotTile
              key={parsed.id}
              id={parsed.id}
              color={null}
              outfit={null}
              size="large"
              className="size-[min(60vh,26rem,calc(90vw_-_3rem),calc(100vw_-_5rem))] rounded-xl"
            />
          ) : (
            <BotAvatarTile
              src={null}
              fallback={parsed.emoji}
              className="size-40 rounded-xl text-6xl"
            />
          )}
        </div>
      }
    />
  )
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
