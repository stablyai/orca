import { ListOrdered } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef } from 'react'
import type { BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import { botGroupSpeechTimeline } from '#shared/bots/groups/bot-group-speech-timeline'
import { getMarkdownFenceRanges } from '#shared/markdown/markdown-fence-scanner'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '../avatars/BotAvatar'
import type { BotGroupSession } from './BotGroupSessionReader'

type Props = {
  hostId: ExecutionHostId
  messages: readonly BotGroupRoomRow[]
  sessions: ReadonlyMap<string, BotGroupSession>
}

export function BotGroupSpeechTimeline(props: Props): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.groups.speechTimeline', 'View messages by time')
  return (
    <Dialog>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button variant="ghost-muted" size="icon-xs" aria-label={label}>
              <ListOrdered aria-hidden className="size-3.5" />
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DialogContent
        size="review"
        showCloseButton
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)]"
      >
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.groups.speechTimelineDescription',
              'Loaded text messages only. Replies without individual timestamps stay together.'
            )}
          </DialogDescription>
        </DialogHeader>
        <SpeechList {...props} />
      </DialogContent>
    </Dialog>
  )
}

const timeOptions: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'medium' }

function SpeechList({ hostId, messages, sessions }: Props): React.JSX.Element {
  const t = useTranslate()
  const lines = useMemo(() => botGroupSpeechTimeline(messages, sessions), [messages, sessions])
  const list = useRef<HTMLOListElement>(null)
  useLayoutEffect(() => {
    const node = list.current
    if (node) {
      node.scrollTop = node.scrollHeight
    }
  }, [])
  const clock = uiDateTimeFormat(timeOptions)
  if (!lines.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('bots.groups.speechTimelineEmpty', 'No text messages to show yet.')}
      </p>
    )
  }
  return (
    <ol
      ref={list}
      className="min-h-0 min-w-0 divide-y divide-border overflow-y-auto overscroll-contain pr-2 scrollbar-sleek"
    >
      {lines.map(({ id, at, speaker, text, peer, bot }) => {
        const from = speaker ?? t('bots.items.activity.you', 'You')
        return (
          <li key={id} className="space-y-1 py-3 text-sm">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="flex min-w-0 max-w-full items-center gap-2 font-medium">
                {bot ? (
                  <BotAvatar
                    bot={{
                      ...bot,
                      hostId: bot.environmentId
                        ? toRuntimeExecutionHostId(bot.environmentId)
                        : hostId
                    }}
                    className="size-6 shrink-0 rounded-md text-xs"
                  />
                ) : null}
                <span className="truncate">
                  {peer === 'asked'
                    ? t('bots.groups.peerAsked', '{{from}} asked {{to}}', { from, to: text })
                    : peer === 'told'
                      ? t('bots.groups.peerTold', '{{from}} told {{to}}', { from, to: text })
                      : from}
                </span>
              </span>
              <span className="min-w-0 text-xs text-muted-foreground tabular-nums">
                {at === null
                  ? t('bots.groups.speechTimeUnknown', 'Time unavailable')
                  : clock.format(at)}
              </span>
            </div>
            {peer ? null : (
              <p className="select-text whitespace-pre-wrap wrap-anywhere">{speechText(text)}</p>
            )}
          </li>
        )
      })}
    </ol>
  )
}

// Keep the original text selectable. Opening a transcript must not load images or run embeds.
function speechText(text: string): React.ReactNode {
  const fences = getMarkdownFenceRanges(text)
  if (!fences.length) {
    return text
  }
  const parts: React.ReactNode[] = []
  let offset = 0
  for (const [start, end] of fences) {
    parts.push(text.slice(offset, start))
    parts.push(
      <code key={start} className="block rounded-md bg-muted px-3 py-2 font-mono text-xs">
        {text.slice(start, end)}
      </code>
    )
    offset = end
  }
  return [...parts, text.slice(offset)]
}
