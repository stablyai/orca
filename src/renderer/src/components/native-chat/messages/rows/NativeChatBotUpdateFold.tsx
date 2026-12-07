// Back-to-back background updates in a bot's chat as one row: a stack of up to 3 distinct kind
// icons (most recent on top), "N updates", the newest line and a chevron. Clicking opens the
// updates in place on a rail, where they stay until clicked again. The row is one line whatever
// arrives, and changes calmly: at most once every 1.5s, latest wins, its number fading up and its
// line crossfading, with no movement.
import { memo, useCallback, useContext, useId, useLayoutEffect, useMemo, useState } from 'react'
import { Brain, ChevronRight, ListTodo, Send, Wrench, Zap } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isBotItemMailSource } from '../../../../../../shared/bots/bot-item-owner'
import {
  nativeChatBotCardOf,
  nativeChatBotMessageCardOf
} from '../../../../../../shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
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

const MAX_FOLD_MARKS = 3

type UpdateMarkKind = 'agent' | 'item' | 'automation' | 'tool' | 'memory' | 'request'
type FoldMarkEntry = { kind: UpdateMarkKind; message: NativeChatMessage }

function updateMarkKind(message: NativeChatMessage): UpdateMarkKind {
  if (message.from) {
    return isBotItemMailSource(message.from) ? 'item' : 'agent'
  }
  if (
    message.automationRun ||
    message.automationSaved ||
    message.waitEnded ||
    message.blocks.some((block) => block.type === 'text' && block.automationResult)
  ) {
    return 'automation'
  }
  const notice = nativeChatNoticeBlock(message.blocks)
  const cardBlock =
    notice ??
    message.blocks.find((block) => block.type === 'text' && nativeChatBotCardOf(block) !== null)
  const card =
    nativeChatBotMessageCardOf(message) ??
    (cardBlock && cardBlock.type === 'text' ? nativeChatBotCardOf(cardBlock) : null)
  if (card?.kind === 'toolAdded') {
    return 'tool'
  }
  if (card?.kind === 'memoryUpdated') {
    return 'memory'
  }
  if (card?.kind === 'botRequest' || card?.kind === 'sentSessionRequest') {
    return 'request'
  }
  return 'item'
}

/** Up to 3 most recent distinct update kinds, ordered oldest-to-newest so the newest sits on top. */
function foldMarks(updates: readonly NativeChatMessage[]): FoldMarkEntry[] {
  const seen = new Set<UpdateMarkKind>()
  const picked: FoldMarkEntry[] = []
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const message = updates[index]!
    const kind = updateMarkKind(message)
    if (seen.has(kind)) {
      continue
    }
    seen.add(kind)
    picked.push({ kind, message })
    if (picked.length >= MAX_FOLD_MARKS) {
      break
    }
  }
  return picked.toReversed()
}

function UpdateMark({
  message,
  kind
}: {
  message: NativeChatMessage
  kind: UpdateMarkKind
}): React.JSX.Element {
  switch (kind) {
    case 'agent':
      return message.from ? (
        <NativeChatAgentMessageMark message={message} from={message.from} />
      ) : (
        <ListTodo aria-hidden className="size-2.75" strokeWidth={2.2} />
      )
    case 'automation':
      return <Zap aria-hidden className="size-2.75" strokeWidth={2.2} />
    case 'tool':
      return <Wrench aria-hidden className="size-2.75" strokeWidth={2.2} />
    case 'memory':
      return <Brain aria-hidden className="size-2.75" strokeWidth={2.2} />
    case 'request':
      return <Send aria-hidden className="size-2.5" strokeWidth={2.2} />
    case 'item':
      return <ListTodo aria-hidden className="size-2.75" strokeWidth={2.2} />
  }
}

function FoldMarkStack({ marks }: { marks: readonly FoldMarkEntry[] }): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-native-chat-bot-fold-marks=""
      className="pointer-events-none relative inline-flex min-h-lh shrink-0 items-center"
    >
      {marks.map((entry, index) => (
        <span
          key={entry.kind}
          data-native-chat-bot-fold-mark={entry.kind}
          style={{ zIndex: index + 1 }}
          className={cn(
            'relative inline-flex size-4.5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--foreground)_7%,var(--chat-canvas))] text-chat-foreground-faint dark:bg-[color-mix(in_srgb,var(--foreground)_9%,var(--chat-canvas))]',
            marks.length > 1 &&
              'ring-[1.5px] ring-chat-canvas group-hover/agent-row:ring-[color-mix(in_srgb,var(--accent)_20%,var(--chat-canvas))]',
            index > 0 && '-ml-1'
          )}
        >
          <UpdateMark message={entry.message} kind={entry.kind} />
        </span>
      ))}
    </span>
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
  const { open: disclosed, setOpen } = useNativeChatDisclosure(disclosureKey, false)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const count = useMemo(() => nativeChatBotFoldCount(updates), [updates])
  const head = useNativeChatCalmFoldHead(count, updates.at(-1)!)
  const [shownMember, setShownMember] = useState<string>()
  const revealKey =
    revealedMember || shownMember
      ? updates.find((message) =>
          botUpdateMemberIds(message).includes(revealedMember ?? shownMember!)
        )?.id
      : undefined
  // A navigation request lives one layout. Keep its member mounted after landing.
  useLayoutEffect(() => {
    if (revealedMember && revealKey) {
      setShownMember(revealedMember)
      setOpen(true)
    }
  }, [revealedMember, revealKey, setOpen])
  const open = disclosed || revealKey !== undefined
  const members = useMemo(() => (open ? updates.map(memberOf) : []), [open, updates])
  const renderMember = useCallback(
    ({ message }: { message: NativeChatMessage }) => (
      <div
        tabIndex={-1}
        data-native-chat-bot-fold-member={message.id}
        className="-mx-1.5 min-h-5.5 rounded-md px-1.5 py-0.5 focus-visible:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-theme-accent"
      >
        <div className="opacity-85">{renderUpdate(message)}</div>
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
  const previousLine =
    previous && (previous.sender ? `${previous.sender}: ${previous.line}` : previous.line)
  const marks = useMemo(() => {
    const headIndex = updates.lastIndexOf(head.newest)
    const shown = headIndex !== -1 ? updates.slice(0, headIndex + 1) : updates
    return foldMarks(shown)
  }, [updates, head.newest])
  return (
    <div data-native-chat-bot-fold="" className="@container/agent-row w-full">
      <div
        data-native-chat-find-skip=""
        className="group/agent-row relative -mx-1 flex h-6 w-[calc(100%+0.5rem)] items-center gap-1.5 rounded-md px-1 font-sans text-sm leading-relaxed text-chat-foreground-faint hover:bg-accent/20"
      >
        <button
          type="button"
          data-native-chat-bot-fold-toggle=""
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-theme-accent"
          onClick={() => {
            // Opening by hand stops following the end, so the row stays put and opens downward.
            if (!open) {
              transcriptScroll?.readerLeavesEnd()
            } else {
              setShownMember(undefined)
            }
            setOpen(!open)
          }}
        >
          <span className="sr-only">{`${countText}: ${lineText}`}</span>
        </button>
        <FoldMarkStack marks={marks} />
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
          {previousLine && previousLine !== lineText ? (
            <span
              key={`old:${head.revision}`}
              className="native-chat-bot-fold-outgoing absolute inset-0 truncate motion-reduce:hidden"
            >
              {previousLine}
            </span>
          ) : null}
          <span
            key={lineText}
            data-native-chat-bot-fold-line=""
            className="block truncate duration-240 animate-in fade-in-0 motion-reduce:animate-none"
          >
            {lineText}
          </span>
        </span>
        <ChevronRight
          aria-hidden
          className={cn(
            'pointer-events-none relative ml-auto size-3.5 shrink-0 translate-x-1.25 transition-transform motion-reduce:transition-none dark:opacity-70',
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
            botUpdates
          />
        </div>
      ) : null}
    </div>
  )
})
