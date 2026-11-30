// Back-to-back background updates in a bot's chat as one row: the newest sender's mark, "N updates",
// the newest line and a chevron. Clicking opens the updates in place on a rail, where they stay until
// clicked again. The row is one line whatever arrives, and changes calmly: at most once every 1.5s,
// latest wins, its number fading up and its line crossfading, with no movement.
import { memo, useContext, useEffect, useId, useRef, useState } from 'react'
import { Bot, ChevronRight, Zap } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { NativeChatToolRunWindowContext } from '../../tools/runs/native-chat-tool-run-window-context'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import {
  nativeChatBotFoldCount,
  nativeChatBotFoldKey
} from '../../conversation/slots/native-chat-bot-chat-folds'
import { NativeChatAgentMessageMark } from './NativeChatAgentMessageCard'
import { nativeChatBotUpdateLine } from './native-chat-bot-update-line'

/** The fold row changes at most this often during a burst; the newest state always lands. */
export const NATIVE_CHAT_BOT_FOLD_CALM_MS = 1500
/** Updates an open fold draws at first; older ones open a page at a time. */
export const NATIVE_CHAT_BOT_FOLD_PAGE = 50

type FoldHead = { count: number; newest: NativeChatMessage }

/** The head the row shows: the first at once, then a newer one no sooner than `calmMs` after the
 *  last change, the newest one waiting winning. One timer, cleared when the row goes. */
export function useNativeChatCalmFoldHead(head: FoldHead, calmMs = NATIVE_CHAT_BOT_FOLD_CALM_MS) {
  const [shown, setShown] = useState(head)
  const changedAt = useRef(0)
  const latest = useRef(head)
  latest.current = head
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const differs = shown.count !== head.count || shown.newest.id !== head.newest.id
  useEffect(() => {
    if (!differs || timer.current !== null) {
      return
    }
    const wait = Math.max(0, changedAt.current + calmMs - Date.now())
    const land = (): void => {
      timer.current = null
      changedAt.current = Date.now()
      setShown(latest.current)
    }
    if (wait === 0) {
      land()
      return
    }
    timer.current = setTimeout(land, wait)
  }, [differs, calmMs])
  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current)
      }
    },
    []
  )
  return shown
}

function UpdateMark({ message }: { message: NativeChatMessage }): React.JSX.Element {
  if (message.from) {
    return <NativeChatAgentMessageMark message={message} from={message.from} />
  }
  return message.automationRun ||
    message.automationSaved ||
    message.waitEnded ||
    message.blocks.some((block) => block.type === 'text' && block.automationResult) ? (
    <Zap aria-hidden className="size-3.5 text-chat-foreground-faint" />
  ) : (
    <Bot aria-hidden className="size-3.5 text-chat-foreground-faint" />
  )
}

export const NativeChatBotUpdateFold = memo(function NativeChatBotUpdateFold({
  updates,
  renderUpdate
}: {
  /** Oldest first; two or more. */
  updates: readonly NativeChatMessage[]
  /** One update as its own row, under the open fold. */
  renderUpdate: (message: NativeChatMessage) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const detailsId = useId()
  const disclosure = useNativeChatDisclosure(nativeChatBotFoldKey(updates), false)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const head = useNativeChatCalmFoldHead({
    count: nativeChatBotFoldCount(updates),
    newest: updates.at(-1)!
  })
  const [pages, setPages] = useState(1)
  const open = disclosure.open || findActive
  const { sender, line } = nativeChatBotUpdateLine(head.newest, t)
  const countText = t('components.native-chat.botFold.count', '{{count}} updates', {
    count: head.count
  })
  const lineText = sender ? `${sender}: ${line}` : line
  const shownChildren = open ? updates.slice(-pages * NATIVE_CHAT_BOT_FOLD_PAGE) : []
  const earlier = updates.length - shownChildren.length
  return (
    <div data-native-chat-bot-fold="" className="@container/agent-row w-full">
      <div className="group/agent-row relative -mx-1 flex h-6 w-[calc(100%+0.5rem)] items-center gap-1.5 rounded-md px-1 font-sans text-sm leading-relaxed text-chat-foreground-faint hover:bg-foreground/[0.04]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            // Opening by hand stops following the end, so the row stays put and opens downward.
            if (!disclosure.open) {
              transcriptScroll?.readerLeavesEnd()
            }
            disclosure.setOpen(!disclosure.open)
          }}
        >
          <span className="sr-only">{`${countText}: ${lineText}`}</span>
        </button>
        <span
          key={`mark:${head.newest.id}`}
          aria-hidden
          className="pointer-events-none relative flex min-h-lh shrink-0 items-center duration-240 animate-in fade-in-0 motion-reduce:animate-none"
        >
          <span className="relative flex size-3.5 items-center justify-center">
            <UpdateMark message={head.newest} />
          </span>
        </span>
        <span
          key={`count:${head.count}`}
          aria-hidden
          data-native-chat-bot-fold-count=""
          className="pointer-events-none shrink-0 whitespace-nowrap font-medium text-chat-foreground duration-120 animate-in fade-in-25 motion-reduce:animate-none"
        >
          {countText}
        </span>
        <span
          key={`line:${head.newest.id}`}
          aria-hidden
          data-native-chat-bot-fold-line=""
          className="pointer-events-none min-w-0 max-w-[48ch] grow basis-0 truncate duration-240 animate-in fade-in-0 motion-reduce:animate-none"
        >
          {lineText}
        </span>
        <ChevronRight
          aria-hidden
          className={cn(
            'pointer-events-none relative ml-auto size-3.5 shrink-0 transition-transform motion-reduce:transition-none dark:opacity-70',
            open && 'rotate-90'
          )}
        />
      </div>
      {open ? (
        // The rail sits under the mark; the updates start at the row's text edge, a step smaller.
        <div
          id={detailsId}
          data-native-chat-bot-fold-children=""
          className="relative mt-1 ml-[7px] flex flex-col gap-1.5 border-l border-foreground/[0.14] pl-[13px] opacity-85 dark:border-foreground/[0.18]"
        >
          {earlier > 0 ? (
            <button
              type="button"
              className="self-start rounded-sm text-xs text-chat-foreground-faint hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setPages((count) => count + 1)}
            >
              {t('components.native-chat.botFold.earlier', 'Show {{count}} earlier', {
                count: Math.min(earlier, NATIVE_CHAT_BOT_FOLD_PAGE)
              })}
            </button>
          ) : null}
          {shownChildren.map((message) => (
            <div
              key={message.id}
              className="min-h-[22px] duration-150 animate-in fade-in-0 motion-reduce:animate-none"
            >
              {renderUpdate(message)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
})
