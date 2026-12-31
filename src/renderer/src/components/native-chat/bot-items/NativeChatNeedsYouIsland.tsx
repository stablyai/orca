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
import { useNativeChatWaitingAsks, type NativeChatWaitingAsk } from './use-native-chat-waiting-ask'

type Props = {
  slots: readonly NativeChatTranscriptSlot[]
  range: NativeChatTranscriptWindow['visibleRange']
  scrollRef: React.RefObject<HTMLDivElement | null>
}

function rowKey(ask: NativeChatWaitingAsk): string {
  return JSON.stringify([ask.slotIndex, ask.rowIndex, ask.item.uid, ask.item.questionId])
}

export function NativeChatNeedsYouIsland({
  slots,
  range,
  scrollRef
}: Props): React.JSX.Element | null {
  const t = useTranslate()
  const asks = useNativeChatWaitingAsks(slots)
  const [outside, setOutside] = useState<ReadonlySet<string>>(() => new Set())
  const start = range?.startIndex
  const end = range?.endIndex
  useEffect(() => {
    const root = scrollRef.current
    if (!root || !asks.length) {
      return
    }
    // Only edge slots can contain both visible and offscreen questions.
    const rows = new Map<Element, string>()
    for (const candidate of asks) {
      const { slotIndex, rowIndex } = candidate
      if (slotIndex === start || slotIndex === end) {
        const row = nativeChatTranscriptSlotRow(root, slotIndex)?.querySelectorAll(
          '[data-bot-needs-you]'
        )[rowIndex]
        if (row) {
          rows.set(row, rowKey(candidate))
        }
      }
    }
    if (!rows.size) {
      return
    }
    const observed = new Set(rows.values())
    const observer = new IntersectionObserver(
      (entries) => {
        setOutside((previous) => {
          const next = new Set([...previous].filter((key) => observed.has(key)))
          for (const entry of entries) {
            const key = rows.get(entry.target)!
            if (entry.isIntersecting) {
              next.delete(key)
            } else {
              next.add(key)
            }
          }
          return next
        })
      },
      { root }
    )
    rows.forEach((_, row) => observer.observe(row))
    return () => {
      observer.disconnect()
      observer.takeRecords()
    }
  }, [asks, scrollRef, start, end])
  const offscreen =
    range &&
    asks.find(
      (candidate) =>
        candidate.slotIndex < range.startIndex ||
        candidate.slotIndex > range.endIndex ||
        ((candidate.slotIndex === start || candidate.slotIndex === end) &&
          outside.has(rowKey(candidate)))
    )
  const ask = offscreen ?? asks[0]
  if (!ask) {
    return null
  }
  const shown = Boolean(offscreen)
  const { item } = ask
  const question = botItemQuestionLine(item.question) || item.question
  const tag =
    asks.length > 1
      ? t('components.native-chat.needsYou.count', 'Needs you · {{count}}', { count: asks.length })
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
      <span className="truncate font-medium text-agent-question-text dark:text-agent-question">
        {tag}
      </span>
      <span className="min-w-0 flex-1 truncate">{question}</span>
      <ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
    </button>
  )
}
