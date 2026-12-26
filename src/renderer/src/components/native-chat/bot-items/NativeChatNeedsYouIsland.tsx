// Floats over the chat's end while an open Needs you row is off screen, and leads back to it.
import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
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
  onJump: (target: { id: string; slotIndex: number }) => void
}

export function NativeChatNeedsYouIsland({ slots, ...props }: Props): React.JSX.Element | null {
  const ask = useNativeChatWaitingAsk(slots)
  return ask ? <QuestionJump key={ask.id} ask={ask} {...props} /> : null
}

function QuestionJump({
  ask,
  range,
  scrollRef,
  onJump
}: Omit<Props, 'slots'> & { ask: NativeChatWaitingAsk }): React.JSX.Element {
  const t = useTranslate()
  const { slotIndex, rowIndex, item } = ask
  // Only a slot at the edge can have some of its questions outside the viewport.
  const atEdge = slotIndex === range?.startIndex || slotIndex === range?.endIndex
  const [edge, setEdge] = useState<'above' | 'below' | null>(null)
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
        const entry = entries.at(-1)!
        const above = entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0)
        setEdge(entry.isIntersecting ? null : above ? 'above' : 'below')
      },
      { root }
    )
    observer.observe(row)
    return () => {
      observer.disconnect()
      setEdge(null)
    }
  }, [atEdge, scrollRef, slotIndex, rowIndex, item.questionId, item.uid])

  const up = atEdge ? edge === 'above' : !!range && slotIndex < range.startIndex
  const shown = atEdge ? edge !== null : !!range && (up || slotIndex > range.endIndex)
  const question = botItemQuestionLine(item.question) || item.question
  const Arrow = up ? ArrowUp : ArrowDown
  const direction = up
    ? t('components.native-chat.needsYou.goToAbove', 'Go to the question above')
    : t('components.native-chat.needsYou.goToBelow', 'Go to the question below')
  const tag = t('components.native-chat.needsYou.tag', 'Needs you')
  return (
    <button
      type="button"
      data-native-chat-needs-you-island=""
      data-shown={shown}
      inert={!shown}
      aria-hidden={!shown || undefined}
      aria-label={`${tag}: ${question} ${direction}`}
      title={question}
      onMouseDown={keepFocusOnPress}
      onClick={() => onJump(ask)}
      className={cn(NATIVE_CHAT_FLOATING_BUTTON_CLASS, 'min-w-0 max-w-96 gap-2 px-3 text-xs')}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
      <span className="shrink-0 font-medium text-agent-question-text dark:text-agent-question">
        {tag}
      </span>
      <span className="min-w-0 truncate">{question}</span>
      <Arrow aria-hidden className="size-3.5 shrink-0" />
    </button>
  )
}
