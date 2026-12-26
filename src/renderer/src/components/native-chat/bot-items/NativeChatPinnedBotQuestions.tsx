import { Activity, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { BotItemOfflineContext } from '@/components/bots/items/bot-item-offline-context'
import { useBotItems } from '@/components/bots/items/use-bot-items'
import { useBotHostOffline } from '@/lib/bot-host-views'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import { NativeChatPinnedBotQuestion } from './NativeChatPinnedBotQuestion'
import { pinnedBotQuestionItems } from './pinned-bot-questions'
import { PINNED_STEP_ATTRIBUTE, usePinnedQuestionFocus } from './use-pinned-question-focus'

/** The questions this bot chat still waits on, kept above the message box one at a time until each is
 *  answered or its item stops needing the owner. Mounted with "Pin a bot's open questions" on. */
export function NativeChatPinnedBotQuestions({
  bot,
  chat,
  focusComposer
}: {
  bot: Bot
  chat: { sessionId: string; target: RuntimeClientTarget }
  focusComposer: () => void
}): React.JSX.Element {
  const hostDown = useNativeChatHostOutage(chat.target) !== null
  const botHostDown = useBotHostOffline(bot.hostId)
  return (
    // Down or reconnecting, an answer can still be drafted; sending waits for the host.
    <BotItemOfflineContext value={hostDown || botHostDown}>
      <PinnedQuestions bot={bot} sessionId={chat.sessionId} focusComposer={focusComposer} />
    </BotItemOfflineContext>
  )
}

function PinnedQuestions({
  bot,
  sessionId,
  focusComposer
}: {
  bot: Bot
  sessionId: string
  focusComposer: () => void
}): React.JSX.Element | null {
  const { read } = useBotItems(bot)
  // A snooze that ends brings its question back.
  const now = useNow(60_000)
  const [picked, setPicked] = useState<{ uid: string; index: number } | null>(null)
  const [visited, setVisited] = useState<readonly string[]>([])
  const items = read ? pinnedBotQuestionItems(bot, sessionId, read.items, now) : []
  const found = items.findIndex((item) => item.uid === picked?.uid)
  // The one answered leaves its place to the next.
  const before = picked?.index ?? 0
  const stay = before < items.length ? before : items.length - 1
  const index = found === -1 ? stay : found
  const item = items[index]
  const shownKey = item ? askKey(item) : ''
  const focus = usePinnedQuestionFocus(
    item ? `${shownKey}:${index}:${items.length}` : '',
    focusComposer
  )
  // The one shown is the pick, so a question coming back from a snooze never takes its place.
  if (item ? picked?.uid !== item.uid || picked.index !== index : picked) {
    setPicked(item ? { uid: item.uid, index } : null)
  }
  const keys = items.map(askKey)
  const kept = visited.filter((key) => keys.includes(key))
  const unseen = Boolean(shownKey) && !kept.includes(shownKey)
  if (unseen || kept.length !== visited.length) {
    setVisited(unseen ? [...kept, shownKey] : kept)
  }
  if (!item) {
    return null
  }
  const step = (by: 1 | -1): void => {
    const next = items[index + by]
    if (next) {
      focus.stepped(by)
      setPicked({ uid: next.uid, index: index + by })
    }
  }
  const stepper =
    items.length > 1 ? (
      <PinnedQuestionStepper index={index} total={items.length} onStep={step} />
    ) : undefined
  return (
    <div {...focus.dockProps} data-native-chat-pinned-bot-questions="">
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4">
        {items.map((entry) =>
          entry === item || visited.includes(askKey(entry)) ? (
            // Once shown it stays, so stepping away keeps what was checked or typed; its effects, and so
            // its reads, stop while hidden.
            <Activity key={askKey(entry)} mode={entry === item ? 'visible' : 'hidden'}>
              <NativeChatPinnedBotQuestion
                bot={bot}
                listed={entry}
                stepper={entry === item ? stepper : undefined}
              />
            </Activity>
          ) : null
        )}
      </div>
    </div>
  )
}

/** By ask too: a new question starts with nothing typed or checked. */
function askKey(item: BotItem): string {
  return `${item.uid}:${item.question?.eventId}`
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
            {...{ [PINNED_STEP_ATTRIBUTE]: step }}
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
