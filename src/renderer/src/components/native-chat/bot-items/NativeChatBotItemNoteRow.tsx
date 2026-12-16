// Item changes in a bot chat: the shared status row for every change, item names as chips that open
// the item in the Items tab (a one-item line opens it from anywhere on the line); the owner's comment
// is their own message, headed by the item's chip. A run of the owner's quick changes to one item
// folds into one row that opens into each change; a line stays on one line (chips and a worker's name
// cut short, a cut-short note opens whole), and a bulk line opens to show every item.
import { useContext, useEffect, useRef, useState } from 'react'
import { ListTodo, MessageSquare } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openBotItemInHome } from '@/components/bots/items/bot-item-open'
import { BotItemCommentImages } from '@/components/bots/items/BotItemCommentImages'
import { findBotForChat } from '@/components/bots/bot-workspace'
import { openBotSession } from '@/components/bots/bot-session-open'
import { readBots } from '@/lib/bot-catalog'
import { useBotItemOwnerName } from '@/lib/bot-item-owner-name'
import type { BotItemNoteView } from '../../../../../shared/bots/bot-item-note'
import { stripSentImagePromptMarkers } from '../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { NativeChatEventRow } from '../messages/events/NativeChatEventRow'
import {
  NATIVE_CHAT_INLINE_CHIP,
  NATIVE_CHAT_ROW_SHARE
} from '../messages/events/native-chat-inline-chip'
import { NativeChatUserBubble } from '../messages/rows/NativeChatUserBubble'
import { NativeChatUserMessageBody } from '../messages/rows/NativeChatUserMessageBody'
import { ItemChip, ItemChipList } from './NativeChatBotItemChip'
import {
  botItemNoteLines,
  botItemNoteRunLine,
  type BotItemNoteLine,
  type BotItemNoteLineChat,
  type BotItemNoteLineLink
} from '../../../../../shared/bots/bot-item-note-lines'
import type { AgentMessageSender } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { SenderChip } from '../messages/agent-senders/NativeChatAgentMessageSenders'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { useNativeChatWorkers } from '../native-chat-workers-context'
import { NativeChatTranscriptScrollContext } from '../viewport/scroll/native-chat-transcript-scroll-context'

export { ItemChip }

/** The chat that made a change, opening that chat. */
function ChatChip({ chat }: { chat: BotItemNoteLineChat }): React.JSX.Element {
  const t = useTranslate()
  const owner = useNativeChatVisualOwner()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  return (
    <button
      type="button"
      aria-label={t('bots.items.chat.openChat', 'Open {{chat}}', { chat: chat.name })}
      className={NATIVE_CHAT_INLINE_CHIP}
      onClick={() => {
        const bot = findBotForChat(readBots(), owner, activeWorktreeId)
        if (bot) {
          // Home Chat by its live session, which a /clear moved past the chat id.
          openBotSession(bot, (chat.home && bot.chatSessionId) || chat.chatId)
        }
      }}
    >
      <MessageSquare className="size-3 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{chat.name}</span>
    </button>
  )
}

/** Chips a bulk line shows before "+N more". */
const CHIPS_SHOWN = 3
const PREVIEW_CHIP =
  '@max-[44em]/event-row:hidden group-has-[[aria-expanded=true]]/event-row:hidden'

/** A linked worker this chat started as the Started row draws it: its chip, opening the worker.
 *  Any other link's name cuts short as a chip does, whole on hover. */
function LinkName({ link }: { link: BotItemNoteLineLink }): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const worker = useNativeChatWorkers().find((each) => each.dispatchId === link.dispatchId)
  if (worker?.address) {
    const sender: AgentMessageSender = {
      party: {
        address: worker.address,
        terminalHandle: worker.address.startsWith('term_') ? worker.address : null,
        orcaSessionId: null
      },
      name: link.name
    }
    return (
      <SenderChip
        from={{ kind: 'agent', senders: [sender], orchestration: null }}
        sender={sender}
        chatWorktreeId={owner?.worktreeId ?? activeWorktreeId}
        target={owner?.target}
        dispatchId={worker.dispatchId}
      />
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={NATIVE_CHAT_ROW_SHARE}>{link.name}</span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {link.name}
      </TooltipContent>
    </Tooltip>
  )
}

/** The line's parts, each its own piece of the one-line row (which spaces them). */
function LineWords({
  line,
  detailRef,
  ownerChange,
  ownerName,
  ownerBotId
}: {
  line: BotItemNoteLine & { kind: 'line' }
  detailRef?: React.Ref<HTMLSpanElement>
  ownerChange?: boolean
  ownerName?: string | null
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const bulk = line.items.length > 1
  const chips = line.items.slice(0, CHIPS_SHOWN)
  const hiddenChips = line.items.length - chips.length
  const after = line.link?.after ?? line.chat?.after
  return (
    <>
      {line.lead ? (
        <span
          className={cn(
            'max-w-full shrink-0 truncate @max-[18em]/event-row:text-xs @max-[18em]/event-row:leading-6',
            !bulk && line.tail && !line.detail && '@max-[15em]/event-row:sr-only'
          )}
        >
          {line.lead}
        </span>
      ) : null}
      {line.chat ? <ChatChip chat={line.chat} /> : null}
      {line.chat && line.link && line.chat.after ? (
        <span className="shrink-0">{line.chat.after}</span>
      ) : null}
      {line.link ? <LinkName link={line.link} /> : null}
      {after ? <span className="shrink-0">{after}</span> : null}
      {bulk ? (
        <span
          className={cn(
            'truncate text-chat-foreground @[44em]/event-row:hidden group-has-[[aria-expanded=true]]/event-row:hidden',
            ownerChange && '@max-[18em]/event-row:hidden'
          )}
        >
          {chips.map((item) => item.title).join(', ')}
        </span>
      ) : null}
      {chips.map((item) => (
        <ItemChip
          key={item.uid}
          item={item}
          className={
            bulk ? PREVIEW_CHIP : '@max-[18em]/event-row:gap-0.5 @max-[18em]/event-row:px-1'
          }
          ownerBotId={ownerBotId}
        />
      ))}
      {hiddenChips > 0 ? (
        <span className={cn('shrink-0 text-xs text-chat-foreground', PREVIEW_CHIP)}>
          {t('bots.items.chat.moreItems', '+{{count}} more', { count: hiddenChips })}
        </span>
      ) : null}
      {line.tail || line.detail ? (
        <span
          ref={detailRef}
          className={
            line.detail ? NATIVE_CHAT_ROW_SHARE : 'shrink-0 truncate @max-[18em]/event-row:text-xs'
          }
        >
          {line.tail}
          {line.detail ? <span className="text-chat-foreground">: {line.detail}</span> : null}
        </span>
      ) : null}
      {ownerName ? (
        <span className="inline-flex min-w-0 max-w-fit shrink items-center gap-1">
          <span aria-hidden className="shrink-0">
            ·
          </span>
          <span className="shrink-0">{t('bots.items.chat.forBotLead', 'For')}</span>
          <span className="min-w-0 truncate font-medium text-chat-foreground" title={ownerName}>
            {ownerName}
          </span>
        </span>
      ) : null}
    </>
  )
}

/** The words as plain text, for the row button's name. */
function lineLabel(line: BotItemNoteLine & { kind: 'line' }, ownerLabel?: string): string {
  const base = [
    line.lead,
    line.chat && [line.chat.name, line.chat.after].filter(Boolean).join(' '),
    line.link && [line.link.name, line.link.after].filter(Boolean).join(' '),
    line.items.map((item) => item.title).join(', '),
    line.tail
  ]
    .filter(Boolean)
    .join(' ')
    .concat(line.detail ? `: ${line.detail}` : '')
  return ownerLabel ? `${base} · ${ownerLabel}` : base
}

/** One item change on the shared status row; a note cut short opens whole under it. */
function QuietLine({
  line,
  note,
  at,
  ownerName
}: {
  line: BotItemNoteLine & { kind: 'line' }
  note: BotItemNoteView
  at?: number
  ownerName?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const ownerBotId = note.owner?.botId
  const chat = useNativeChatVisualOwner()
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const bulk = line.items.length > 1
  const [cut, setCut] = useState(false)
  const measuredCut = useRef(false)
  const detail = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    const node = detail.current
    if (!node || !line.detail || bulk) {
      return
    }
    // A fresh observation reports the initial size after the transcript's synchronous commits.
    return observeElementResize(node, () => {
      const next = node.scrollWidth > node.clientWidth + 1
      if (next !== measuredCut.current) {
        measuredCut.current = next
        setCut(next)
      }
    })
  }, [line, bulk])
  // A one-item line opens its item anywhere on it; the chip stays the keyboard target.
  const opens = line.items.length === 1 ? line.items[0]!.uid : undefined
  const ownerLabel = ownerName
    ? t('bots.items.chat.forBot', 'For {{name}}', { name: ownerName })
    : undefined
  return (
    <div
      className={cn(opens && 'cursor-pointer')}
      onClick={
        opens
          ? (event) => {
              if (!(event.target instanceof Element && event.target.closest('button'))) {
                openBotItemInHome(opens, ownerBotId, chat)
              }
            }
          : undefined
      }
    >
      <NativeChatEventRow
        icon={<ListTodo className="size-3.5" aria-hidden />}
        label={lineLabel(line, ownerLabel)}
        timestamp={at}
        alwaysShowChevron
        disclosureKey={bulk || cut ? `item-note:${note.noteId}:${line.items[0]!.uid}` : undefined}
        onOpenChange={(open) => {
          if (open) {
            transcriptScroll?.readerLeavesEnd()
          }
        }}
        detailsAreRows={bulk}
        details={
          bulk ? (
            <ItemChipList items={line.items} ownerBotId={ownerBotId} detail={line.detail} />
          ) : cut ? (
            <p className="whitespace-pre-wrap">{line.detail}</p>
          ) : undefined
        }
      >
        <LineWords
          line={line}
          detailRef={detail}
          ownerChange={note.by === 'owner'}
          ownerName={ownerName}
          ownerBotId={ownerBotId}
        />
      </NativeChatEventRow>
    </div>
  )
}

function CommentRow({
  line,
  messageId,
  belowAnother,
  ownerName,
  ownerBotId
}: {
  line: BotItemNoteLine & { kind: 'comment' }
  messageId: string
  belowAnother: boolean
  ownerName?: string | null
  ownerBotId?: string
}) {
  const t = useTranslate()
  const text = stripSentImagePromptMarkers(line.text, line.images?.length ?? 0)
  return (
    // A message, so a full row gap (gap-4) below what the note drew above it, not the lines' gap-1.5.
    <div className={cn('flex flex-col items-end gap-1', belowAnother && 'mt-2.5')}>
      {line.images ? <BotItemCommentImages images={line.images} inChat /> : null}
      {/* The item heads the bubble, as on the phone. */}
      <NativeChatUserBubble className="flex flex-col gap-1.5">
        {/* A bubble's head, not a row's share: it fits the bubble instead. */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 self-start">
          <ItemChip item={line.item} className="max-w-full flex-none" ownerBotId={ownerBotId} />
          {ownerName ? (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-chat-foreground-faint">
              <span aria-hidden className="shrink-0">
                ·
              </span>
              <span className="shrink-0">{t('bots.items.chat.forBotLead', 'For')}</span>
              <span className="min-w-0 truncate font-medium text-chat-foreground" title={ownerName}>
                {ownerName}
              </span>
            </span>
          ) : null}
        </div>
        {text.trim() ? <NativeChatUserMessageBody messageId={messageId} markdown={text} /> : null}
      </NativeChatUserBubble>
    </div>
  )
}

function Lines({
  note,
  at,
  ownerName
}: {
  note: BotItemNoteView
  at?: number
  ownerName?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const lines = botItemNoteLines(note, t)
  const firstActivityIndex = lines.findIndex((line) => line.kind === 'line')
  return (
    <>
      {lines.map((line, index) =>
        line.kind === 'comment' ? (
          <CommentRow
            key={`comment:${line.item.uid}`}
            line={line}
            messageId={`item-comment:${note.noteId}:${line.item.uid}`}
            belowAnother={index > 0}
            ownerName={firstActivityIndex === -1 && index === 0 ? ownerName : null}
            ownerBotId={note.owner?.botId}
          />
        ) : (
          <QuietLine
            key={`line:${line.items[0]!.uid}`}
            line={line}
            note={note}
            at={at}
            ownerName={index === firstActivityIndex ? ownerName : null}
          />
        )
      )}
    </>
  )
}

export function NativeChatBotItemNoteRow({
  note,
  timestamp
}: {
  note: BotItemNoteView
  timestamp?: number
}): React.JSX.Element {
  const t = useTranslate()
  const ownerName = useBotItemOwnerName(note.owner)
  if (!note.run) {
    return (
      <div className="flex flex-col gap-1.5">
        <Lines note={note} at={note.at ?? timestamp} ownerName={ownerName} />
      </div>
    )
  }
  const line = botItemNoteRunLine(note.run, t)
  const ownerLabel = ownerName
    ? t('bots.items.chat.forBot', 'For {{name}}', { name: ownerName })
    : undefined
  return (
    <NativeChatEventRow
      icon={<ListTodo className="size-3.5" aria-hidden />}
      label={lineLabel(line, ownerLabel)}
      timestamp={timestamp}
      alwaysShowChevron
      disclosureKey={`item-note-run:${note.noteId}`}
      clampDetails={false}
      details={
        <div className="flex flex-col gap-0.5">
          {note.run.map((change) => (
            <Lines key={change.noteId} note={change} />
          ))}
        </div>
      }
    >
      <LineWords line={line} ownerName={ownerName} ownerBotId={note.owner?.botId} />
    </NativeChatEventRow>
  )
}
