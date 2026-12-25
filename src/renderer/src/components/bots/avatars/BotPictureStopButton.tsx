// A bot's picture while one is being made for it, in a list row: the spinner is a stop control, so the
// run can be ended without opening the picker.
import { X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import { BotAvatar } from './BotAvatar'
import { stopBotPictureGeneration, useBotPictureGenerating } from './avatar-generation-requests'

export function BotStoppableAvatar({
  bot,
  className,
  stopClassName
}: {
  bot: Bot
  className: string
  /** The picture's corner radius, which the stop control matches. */
  stopClassName: string
}): React.JSX.Element {
  const stoppable = useBotPictureGenerating(bot)
  return (
    <span className="relative flex">
      <BotAvatar bot={bot} className={className} />
      {stoppable ? <StopPictureButton bot={bot} className={stopClassName} /> : null}
    </span>
  )
}

/** Frames a picture button with a small stop mark on its corner, for where a click on the picture opens
 *  its picker. The frame sits outside the callers' disabled fieldsets: stopping is a local call, so it
 *  works while the host is offline or controls are off. */
export function BotPictureStopFrame({
  bot,
  children
}: {
  bot: Bot
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="relative inline-flex shrink-0">
      {children}
      <BotPictureCornerStop bot={bot} />
    </span>
  )
}

function BotPictureCornerStop({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const stoppable = useBotPictureGenerating(bot)
  if (!stoppable) {
    return null
  }
  const label = t('bots.avatar.generate.stopPicture', 'Stop generating picture')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={() => stopBotPictureGeneration(bot)}
          className="absolute -top-1 -right-1 z-10 flex size-4 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-2.5" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function StopPictureButton({ bot, className }: { bot: Bot; className: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={t('bots.avatar.generate.stopPicture', 'Stop generating picture')}
          onClick={(event) => {
            // The row opens the bot on a click; this one only stops the picture.
            event.stopPropagation()
            stopBotPictureGeneration(bot)
          }}
          className={cn(
            'absolute inset-0 flex cursor-pointer items-center justify-center bg-black/80 text-white opacity-0 outline-none transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
            className
          )}
        >
          <X className="size-1/2 max-h-4 max-w-4" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {t('bots.avatar.generate.stopTip', 'Generating… click to stop')}
      </TooltipContent>
    </Tooltip>
  )
}
