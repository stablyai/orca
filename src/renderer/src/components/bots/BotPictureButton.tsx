// A bot's picture, edited where it shows: a click opens the picture picker in a popover. Only Use saves
// a generated picture; closing the popover cancels any run and discards any waiting preview.
import { useRef, useState } from 'react'
import { useBotHostHas } from '@/lib/bot-host-status'
import {
  BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY,
  BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY,
  BOTS_SLACK_ICON_RUNTIME_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import { Pencil } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import type { useBotPictureSetting } from '../settings/bots/use-bot-picture-setting'
import { BotAvatar } from './BotAvatar'
import { BOT_EDIT_HINT } from './bot-edit-hint'
import { BOT_PICTURE_DROP_OUTLINE, BotPicturePicker, pictureTakesLook } from './BotPicturePicker'
import { useGenerateFace } from './AvatarGenerateFace'

export function BotPictureButton({
  bot,
  picture,
  avatarClassName,
  className,
  children
}: {
  bot: Bot
  picture: ReturnType<typeof useBotPictureSetting>
  avatarClassName: string
  className?: string
  /** Drawn over the picture, such as its status. */
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const colors = useBotHostHas(bot.hostId, BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY)
  const outfits = useBotHostHas(bot.hostId, BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY)
  const [open, setOpen] = useState(false)
  // A host that sends Slack the drawn picture gives it the color and outfit too.
  const slackIcon = useBotHostHas(bot.hostId, BOTS_SLACK_ICON_RUNTIME_CAPABILITY)
  // The note is only for a mascot's color and outfit, which an older host's Slack icon leaves out; an
  // image (one being generated included) has neither.
  const look = pictureTakesLook(picture.value, picture.custom)
  const slackNote = (onGenerate: boolean): React.ReactNode =>
    bot.slack && look && !onGenerate && !slackIcon && (outfits || colors) ? (
      <p className="text-center text-xs text-muted-foreground">
        {outfits
          ? t('settings.bots.avatarSlackNote', 'Slack gets the picture, not the color or outfit.')
          : t('settings.bots.avatarSlackNoteColor', 'Slack gets the picture, not the color.')}
      </p>
    ) : null
  // Uploads counted when the last run was asked for: a picture taken in since keeps the slot.
  const uploadsAtGenerate = useRef(0)
  const face = useGenerateFace(
    () => picture.uploads() === uploadsAtGenerate.current,
    () => {
      uploadsAtGenerate.current = picture.uploads()
    },
    { owner: () => ({ kind: 'bot', bot }) }
  )
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          face.dismiss()
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'group/edit relative shrink-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default',
            className
          )}
          aria-label={t('settings.bots.editPicture', 'Edit bot picture')}
        >
          <BotAvatar bot={bot} className={avatarClassName} />
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-0 flex items-center justify-center rounded-[inherit] bg-black/55 text-white',
              BOT_EDIT_HINT
            )}
          >
            <Pencil className="size-1/2 max-h-4 max-w-4" />
          </span>
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent
        // A window too short for the open picker scrolls the card; any other fits it whole.
        wheelScroll
        className="flex w-80 flex-col"
      >
        {/* The whole popover takes a dropped picture, so all of it is outlined while one is dragged;
            the padding keeps the picture and caption clear of its edges. */}
        <div
          className={cn(
            BOT_PICTURE_DROP_OUTLINE,
            'scrollbar-sleek min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-3 pb-2'
          )}
        >
          <BotPicturePicker
            value={picture.value}
            custom={picture.custom}
            onChange={picture.pick}
            onUpload={picture.upload}
            onUndo={picture.undo}
            color={picture.color}
            onColorChange={colors ? picture.pickColor : undefined}
            outfit={picture.outfit}
            onOutfitChange={outfits ? picture.pickOutfit : undefined}
            footer={slackNote}
            generate={face}
            onIntakeStart={picture.beginIntake}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
