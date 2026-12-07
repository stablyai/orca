import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { useBotItems } from '@/components/bots/items/use-bot-items'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { nativeChatPinsBotQuestions } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { NativeChatPinnedBotQuestion } from './NativeChatPinnedBotQuestion'
import { pinnedBotQuestionItems } from './pinned-bot-questions'

/** With "Pin a bot's open questions" on, the questions this bot chat still waits on, kept above the
 *  message box one at a time until each is answered or its item stops needing the owner. */
export function NativeChatPinnedBotQuestions({
  bot,
  sessionId
}: {
  /** Null where the chat isn't a bot's, or its server can't take an answer. */
  bot: Bot | null
  sessionId: string
}): React.JSX.Element | null {
  const pinned = useAppStore((state) => nativeChatPinsBotQuestions(state.settings))
  return pinned && bot ? <PinnedQuestions bot={bot} sessionId={sessionId} /> : null
}

function PinnedQuestions({
  bot,
  sessionId
}: {
  bot: Bot
  sessionId: string
}): React.JSX.Element | null {
  const { read } = useBotItems(bot)
  // A snooze that ends brings its question back.
  const now = useNow(60_000)
  const [picked, setPicked] = useState<string | null>(null)
  const items = read ? pinnedBotQuestionItems(bot, sessionId, read.items, now) : []
  const found = items.findIndex((item) => item.uid === picked)
  const index = found === -1 ? 0 : found
  const item = items[index]
  if (!item) {
    return null
  }
  return (
    <div
      className="scrollbar-sleek max-h-1/2 min-h-0 shrink-[4] overflow-y-auto"
      data-native-chat-pinned-bot-questions=""
    >
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4">
        <NativeChatPinnedBotQuestion
          // Keyed by ask too: a new question starts with nothing typed or checked.
          key={`${item.uid}:${item.question?.eventId}`}
          bot={bot}
          listed={item}
          stepper={
            items.length > 1 ? (
              <PinnedQuestionStepper
                index={index}
                total={items.length}
                onStep={(step) => setPicked(items[index + step]?.uid ?? null)}
              />
            ) : undefined
          }
        />
      </div>
    </div>
  )
}

function PinnedQuestionStepper({
  index,
  total,
  onStep
}: {
  index: number
  total: number
  onStep: (step: 1 | -1) => void
}): React.JSX.Element {
  const t = useTranslate()
  const arrow = (step: 1 | -1): React.JSX.Element => {
    const label =
      step === 1
        ? t('components.native-chat.pinnedQuestions.next', 'Next question')
        : t('components.native-chat.pinnedQuestions.previous', 'Previous question')
    const Icon = step === 1 ? ChevronRight : ChevronLeft
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            disabled={step === 1 ? index === total - 1 : index === 0}
            onClick={() => onStep(step)}
          >
            <Icon />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <span className="flex items-center gap-0.5">
      {arrow(-1)}
      <span aria-live="polite" className="tabular-nums">
        {t('bots.items.view.placeOf', '{{index}} of {{total}}', { index: index + 1, total })}
      </span>
      {arrow(1)}
    </span>
  )
}
