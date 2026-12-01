// Back-to-back background updates in a bot's chat as one row: the newest sender's mark, "N updates",
// the newest line and a chevron. Clicking opens the updates in place on a rail, where they stay until
// clicked again. The row is one line whatever arrives, and changes calmly: at most once every 1.5s,
// latest wins, its number fading up and its line crossfading, with no movement.
import { memo, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react'
import { Bot, ChevronRight, Zap } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { NativeChatFoldFindQuery } from '../../tools/runs/native-chat-tool-run-window-context'
import { NativeChatToolRunMembers } from '../../tools/runs/NativeChatToolRunMembers'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import {
  nativeChatBotFoldCount,
  nativeChatBotFoldKey,
  botUpdateMemberIds
} from '../../conversation/slots/native-chat-bot-chat-folds'
import { NativeChatAgentMessageMark } from './NativeChatAgentMessageCard'
import { nativeChatBotUpdateLine } from './native-chat-bot-update-line'
import { useNativeChatCalmFoldHead } from './use-native-chat-calm-fold-head'

const MAX_FIND_PINS = 8
type FoldMember = { key: string; message: NativeChatMessage; focusable: true }
const membersByMessage = new WeakMap<NativeChatMessage, FoldMember>()

function memberOf(message: NativeChatMessage): FoldMember {
  let member = membersByMessage.get(message)
  if (!member) {
    member = { key: message.id, message, focusable: true }
    membersByMessage.set(message, member)
  }
  return member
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
  renderUpdate,
  foldKey,
  revealedMember
}: {
  /** Oldest first; two or more. */
  updates: readonly NativeChatMessage[]
  /** One update as its own row, under the open fold. */
  renderUpdate: (message: NativeChatMessage) => React.ReactNode
  foldKey?: string
  revealedMember?: string
}): React.JSX.Element {
  const t = useTranslate()
  const detailsId = useId()
  const disclosureKey = foldKey ? `bot-fold:${foldKey}` : nativeChatBotFoldKey(updates)
  const disclosure = useNativeChatDisclosure(disclosureKey, false)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const query = useContext(NativeChatFoldFindQuery).trim().toLocaleLowerCase()
  const count = useMemo(() => nativeChatBotFoldCount(updates), [updates])
  const head = useNativeChatCalmFoldHead(count, updates.at(-1)!)
  const [dismissedQuery, setDismissedQuery] = useState('')
  const [shownMember, setShownMember] = useState<string>()
  const revealKey =
    revealedMember || shownMember
      ? updates.find((message) =>
          botUpdateMemberIds(message).includes(revealedMember ?? shownMember!)
        )?.id
      : undefined
  // A navigation request lives one layout. Keep its member mounted after landing.
  useEffect(() => {
    if (revealedMember && revealKey) {
      setShownMember(revealedMember)
    }
  }, [revealedMember, revealKey])
  const matching = useMemo(() => {
    const found: string[] = []
    if (query && query !== dismissedQuery) {
      for (const message of updates) {
        // Mail cards render this same preview. Find verifies the resulting DOM range.
        if (
          message.from &&
          !message.automationRun &&
          nativeChatBotUpdateLine(message, t).line.toLocaleLowerCase().includes(query)
        ) {
          found.push(message.id)
          if (found.length === MAX_FIND_PINS) {
            break
          }
        }
      }
    }
    return found
  }, [query, dismissedQuery, t, updates])
  const open = disclosure.open || revealKey !== undefined || matching.length > 0
  const members = useMemo(() => (open ? updates.map(memberOf) : []), [open, updates])
  const renderMember = useCallback(
    ({ message }: { message: NativeChatMessage }) => (
      <div data-native-chat-bot-fold-member={message.id} className="min-h-5.5">
        {renderUpdate(message)}
      </div>
    ),
    [renderUpdate]
  )
  const { sender, line } = nativeChatBotUpdateLine(head.newest, t)
  const countText = t('components.native-chat.botFold.count', '{{count}} updates', {
    count: head.count
  })
  const lineText = sender ? `${sender}: ${line}` : line
  const previous = head.previous && nativeChatBotUpdateLine(head.previous, t)
  return (
    <div data-native-chat-bot-fold="" className="@container/agent-row w-full">
      <div
        data-native-chat-find-skip=""
        className="group/agent-row relative -mx-1 flex h-6 w-[calc(100%+0.5rem)] items-center gap-1.5 rounded-md px-1 font-sans text-sm leading-relaxed text-chat-foreground-faint hover:bg-accent/20"
      >
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            // Opening by hand stops following the end, so the row stays put and opens downward.
            if (!open) {
              transcriptScroll?.readerLeavesEnd()
            } else {
              setDismissedQuery(query)
              setShownMember(undefined)
            }
            disclosure.setOpen(!open)
          }}
        >
          <span className="sr-only">{`${countText}: ${lineText}`}</span>
        </button>
        <span
          aria-hidden
          className="pointer-events-none relative flex min-h-lh shrink-0 items-center"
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
          aria-hidden
          className="pointer-events-none relative min-w-0 max-w-[48ch] grow basis-0"
        >
          {previous && head.previous?.id !== head.newest.id ? (
            <span
              key={`old:${head.newest.id}`}
              className="native-chat-bot-fold-outgoing absolute inset-0 truncate motion-reduce:hidden"
            >
              {previous.sender ? `${previous.sender}: ${previous.line}` : previous.line}
            </span>
          ) : null}
          <span
            key={head.newest.id}
            data-native-chat-bot-fold-line=""
            className="block truncate duration-240 animate-in fade-in-0 motion-reduce:animate-none"
          >
            {lineText}
          </span>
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
        <div id={detailsId}>
          <NativeChatToolRunMembers
            rows={members}
            renderRow={renderMember}
            measurementKey={disclosureKey}
            revealRowKey={revealKey}
            findRowKeys={matching}
            botUpdates
          />
        </div>
      ) : null}
    </div>
  )
})
