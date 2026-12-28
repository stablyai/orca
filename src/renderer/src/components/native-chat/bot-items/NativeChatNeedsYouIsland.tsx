import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { NativeChatTranscriptWindow } from '../viewport/virtualization/native-chat-transcript-window-types'
import { nativeChatTranscriptSlotRow } from '../viewport/navigation/use-native-chat-rail-jump-landing'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botItemQuestionLine } from '#shared/bots/items/bot-item-ask'
import type { NativeChatTranscriptSlot } from '../conversation/slots/native-chat-transcript-slots'
import {
  keepFocusOnPress,
  NATIVE_CHAT_FLOATING_BUTTON_CLASS
} from '../viewport/scroll/native-chat-floating-button'
import { useNativeChatWaitingAsk, type NativeChatWaitingAsk } from './use-native-chat-waiting-ask'

type Props = {
  slots: readonly NativeChatTranscriptSlot[]
  range: NativeChatTranscriptWindow['visibleRange']
  scrollRef: React.RefObject<HTMLDivElement | null>
}

export function NativeChatNeedsYouIsland({ slots, ...props }: Props): React.JSX.Element | null {
  const ask = useNativeChatWaitingAsk(slots)
  return ask ? <QuestionButton key={ask.id} ask={ask} {...props} /> : null
}

function QuestionButton({
  ask,
  range,
  scrollRef
}: Omit<Props, 'slots'> & { ask: NativeChatWaitingAsk }): React.JSX.Element {
  const t = useTranslate()
  const { slotIndex, rowIndex, item } = ask
  // Only a slot at the edge can have some of its questions outside the viewport.
  const atEdge = slotIndex === range?.startIndex || slotIndex === range?.endIndex
  const [outside, setOutside] = useState(false)
  useEffect(() => {
    const root = scrollRef.current
    if (!root || !atEdge) {
      return
    }
    const row = nativeChatTranscriptSlotRow(root, slotIndex)?.querySelectorAll(
      '[data-bot-needs-you]'
    )[rowIndex]
    if (!row) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setOutside(!entries.at(-1)!.isIntersecting)
      },
      { root }
    )
    observer.observe(row)
    return () => {
      observer.disconnect()
      setOutside(false)
    }
  }, [atEdge, scrollRef, slotIndex, rowIndex, item.questionId, item.uid])

  const shown = atEdge
    ? outside
    : !!range && (slotIndex < range.startIndex || slotIndex > range.endIndex)
  const question = botItemQuestionLine(item.question) || item.question
  const tag =
    ask.count > 1
      ? t('components.native-chat.needsYou.count', 'Needs you · {{count}}', { count: ask.count })
      : t('components.native-chat.needsYou.tag', 'Needs you')
  return (
    <button
      type="button"
      data-native-chat-needs-you-island=""
      data-shown={shown}
      inert={!shown}
      aria-hidden={!shown || undefined}
      aria-label={`${tag}: ${question}`}
      title={question}
      onMouseDown={keepFocusOnPress}
      onClick={ask.open}
      className={cn(NATIVE_CHAT_FLOATING_BUTTON_CLASS, 'min-w-0 max-w-96 gap-2 px-3 text-xs')}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
      <span className="shrink-0 font-medium text-agent-question-text dark:text-agent-question">
        {tag}
      </span>
      <span className="min-w-0 truncate">{question}</span>
      <ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
    </button>
  )
}
