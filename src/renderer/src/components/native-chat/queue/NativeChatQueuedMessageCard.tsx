import { QueuedMessageImageCount } from '@/components/native-chat/queue/NativeChatQueuedMessageImageCount'
import {
  NativeChatReplyQuoteChip,
  nativeChatReplySummaryOmits
} from '../composer/reply/NativeChatReplyQuoteChip'
import { nativeChatReplyQuoteOf } from '../composer/reply/native-chat-reply-quote'
import type { QueuedMessageDragPresentation } from '@/components/native-chat/queue/NativeChatQueuedMessageRows'
import { useId, useState } from 'react'
import { AlertCircle, ListEnd, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { isMacPlatform } from '@/components/native-chat/pane/routing/native-chat-shortcut'
import {
  queuedMessageCardLine,
  queuedMessageCardNeedsAttention,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { NativeChatAgentMessageSenders } from '@/components/native-chat/messages/agent-senders/NativeChatAgentMessageSenders'
import {
  NativeChatTypedByQueuedLine,
  useOtherPersonTypist
} from '@/components/native-chat/NativeChatTypedByTag'
import { NativeChatPendingIcon } from '@/components/native-chat/queue/NativeChatPendingIcon'
import {
  QueuedMessageSendNowIcon,
  queuedMessageCardSendNow
} from '@/components/native-chat/queue/NativeChatQueuedMessageSendNow'
import type { QueuedMessagesPendingAction } from '@/components/native-chat/queue/use-structured-agent-session-queued-messages'
import { useNativeChatClippedLine } from '@/components/native-chat/queue/use-native-chat-clipped-line'
import {
  QUEUED_ROW_REVEAL,
  QUEUED_ROW_INSET_VAR,
  QUEUED_ROW_TARGET,
  QueuedMessageRowTool,
  queuedRowToolsMask
} from '@/components/native-chat/queue/NativeChatQueuedMessageRowTools'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import {
  QUEUED_PAUSED_CAPTION_NARROW,
  QUEUED_PAUSED_CAPTION_WIDE,
  QUEUED_PAUSED_ROW_INDENT,
  queuedMessagePausedAction,
  queuedMessagePausedDetail,
  queuedMessagePausedPresentation
} from './native-chat-queued-paused-card'
import { NativeChatDetailsDisclosure } from '../messages/diagnostics/NativeChatProviderDetails'
import {
  NativeChatQueuedMessageComposer,
  type QueuedEditAttachTarget
} from '@/components/native-chat/queue/editing/NativeChatQueuedMessageComposer'
import type { QueuedMessageInlineEditor } from '@/components/native-chat/queue/editing/native-chat-queued-edit-session'
import { nativeChatImageLabelCopy } from '@/components/native-chat/media/images/native-chat-image-label'
import { QueuedMessageFullText } from '@/components/native-chat/queue/NativeChatQueuedMessageFullText'
import { QueuedMessageExpandToggle } from '@/components/native-chat/queue/NativeChatQueuedMessageExpandToggle'
import { queuedMessageCardCaption } from './native-chat-queued-card-caption'

export function NativeChatQueuedMessageCard({
  card,
  chatWorktreeId,
  agentName,
  statedFailures,
  showsSteerShortcut,
  agentWorking,
  steerInterrupts = false,
  steerHeld = false,
  pending = null,
  onSteer,
  onDelete,
  onEdit,
  editor,
  editAttachTo,
  editDisabled = false,
  drag
}: {
  card: QueuedMessageCard
  /** The chat's worktree, whose host its sender is found on; null shows the sender unlinked. */
  chatWorktreeId: string | null
  agentName?: string
  statedFailures?: readonly AgentSessionFailureFact[]
  /** Only the head card answers Cmd/Ctrl+Shift+Enter; only it may show the chord. */
  showsSteerShortcut: boolean
  /** The agent is working: a steerable card's action reads Steer, otherwise Send. */
  agentWorking: boolean
  /** Sending into the running turn cancels it first: Steer reads Interrupt & send. */
  steerInterrupts?: boolean
  /** The chat reads Stopping: the card waits for the stop (`NativeChatQueuedMessageList`). */
  steerHeld?: boolean
  /** Disable the card during its own action or Clear all; spin only the pressed action. */
  pending?: QueuedMessagesPendingAction | null
  onSteer: () => void
  onDelete: () => void
  /** Absent when the host cannot edit in place: the card then offers no Edit at all. */
  onEdit?: () => void
  /** This card is being edited here: the editor replaces its text and its actions. */
  editor?: QueuedMessageInlineEditor
  /** The chat files added in the editor attach to. */
  editAttachTo?: QueuedEditAttachTarget
  /** Another card in this pane is being edited. */
  editDisabled?: boolean
  drag?: QueuedMessageDragPresentation
}): React.JSX.Element {
  const t = useTranslate()
  const caption = queuedMessageCardCaption(card, agentName, statedFailures, t)
  const reason = queuedMessageCardCaption(card, agentName, statedFailures, t, 'reason')
  const cardText = queuedMessageCardLine(card, nativeChatImageLabelCopy(t))
  // A reply's card leads with the user's own words; its quote sits under them, muted, and opens
  // in full so the user can check what the agent will read.
  const replyQuote = nativeChatReplyQuoteOf(cardText)
  const line = replyQuote ? replyQuote.rest.trim() : cardText
  const returned = card.state === 'returned'
  const attention = queuedMessageCardNeedsAttention(card)
  const failed = attention && caption !== null
  const sendNow = queuedMessageCardSendNow(card, agentWorking, steerInterrupts, t)
  // A retry that would cancel the running turn says so instead of reading Retry.
  const retries = failed && sendNow.action !== 'interrupt'
  const pausedAction = queuedMessagePausedAction(card)
  const pausedDetail = queuedMessagePausedDetail(card)
  const paused = queuedMessagePausedPresentation({
    reason,
    pausedAction,
    retries,
    waitsForAgent: Boolean(card.waitsForAgent)
  })
  const busy = pending !== null
  const isMac = isMacPlatform()
  // Allow inspecting clipped text before acting; another agent may have authored the card.
  const [expanded, setExpanded] = useState(false)
  const [clipped, measureLine] = useNativeChatClippedLine(false)
  const [quoteClipped, measureQuote] = useNativeChatClippedLine(false)
  const textId = useId()
  const typist = useOtherPersonTypist(card.typist)
  const sender = card.from ? (
    <NativeChatAgentMessageSenders from={card.from} chatWorktreeId={chatWorktreeId} queued />
  ) : card.itemOwner || typist ? (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2">
      {card.itemOwner ? (
        <NativeChatAgentMessageSenders
          itemOwner={card.itemOwner}
          chatWorktreeId={chatWorktreeId}
          queued
        />
      ) : null}
      {typist ? <NativeChatTypedByQueuedLine typist={typist} /> : null}
    </div>
  ) : null
  if (editor) {
    return (
      // The editor fills the row, so a drop anywhere on the card reaches it.
      <li data-queued-message-id={card.messageId} data-queued-message-state={card.state}>
        <NativeChatQueuedMessageComposer
          editor={editor}
          attachTo={editAttachTo}
          sender={sender}
          images={card.images ? <QueuedMessageImageCount images={card.images} /> : null}
        />
      </li>
    )
  }
  const editable = card.hold !== 'sending' && !card.notEditable && onEdit !== undefined
  const toolCount = card.hold === 'sending' ? 0 : editable ? 2 : 1
  const toolStyle:
    | (React.CSSProperties & { '--queued-tools-mask': string; '--queued-tools-width': string })
    | undefined =
    toolCount > 0
      ? {
          '--queued-tools-mask': queuedRowToolsMask(toolCount),
          '--queued-tools-width':
            toolCount === 1
              ? 'max(24px, calc(var(--spacing) * 6))'
              : 'calc(max(24px, calc(var(--spacing) * 6)) + max(24px, calc(var(--spacing) * 6)) + 1px)'
        }
      : undefined
  return (
    <li
      ref={drag?.rowRef}
      style={drag?.rowStyle}
      data-queued-message-id={card.messageId}
      data-queued-message-state={card.state}
      // Touch has no hover: a tap focuses the row, and focus-within reveals its tools there only, so a mouse click never pins them.
      tabIndex={-1}
      className={cn(
        'group/queued relative px-2.5 py-1.5 outline-none',
        // Lit while the chat's composer shows Steer queued: the card that press would send.
        showsSteerShortcut &&
          '[[data-native-chat-root]:has([data-native-chat-steer-preview=steer-queued])_&]:bg-accent'
      )}
    >
      {drag?.insertion ? (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-x-0 h-0.5 bg-primary',
            drag.insertion === 'before' ? 'top-0' : 'bottom-0'
          )}
        />
      ) : null}
      <div className={cn('flex gap-1', expanded ? 'items-start' : 'items-center')}>
        {/* Opened, the icon sits on the full text's first line. */}
        <span
          className={cn(
            'relative flex w-3.5 shrink-0 items-center justify-center',
            expanded ? 'mt-1 h-5' : 'h-3.5'
          )}
        >
          {attention && !drag?.grip ? (
            <AlertCircle className="size-3.5 text-destructive" aria-hidden />
          ) : (
            <ListEnd
              className={cn(
                'size-3.5 text-muted-foreground',
                drag?.grip &&
                  'group-hover/queued:opacity-0 group-has-[:focus-visible]/queued:opacity-0 [@media(hover:none)]:opacity-0'
              )}
              aria-hidden
            />
          )}
          {drag?.grip}
        </span>
        <div
          className={cn(
            'min-w-0 flex-1',
            // The line fades out under the revealed tools; shown while acting, so a pressed tool never vanishes.
            // An opened paused card keeps the full width for its text, fading under the tools instead.
            toolCount > 0 &&
              (expanded && !pausedAction
                ? '[padding-right:var(--queued-tools-width)]'
                : busy
                  ? '[mask-image:var(--queued-tools-mask)]'
                  : 'group-hover/queued:[mask-image:var(--queued-tools-mask)] group-has-[:focus-visible]/queued:[mask-image:var(--queued-tools-mask)] [@media(hover:none)]:group-focus-within/queued:[mask-image:var(--queued-tools-mask)]')
          )}
          style={toolStyle}
        >
          {sender}
          {expanded ? (
            <QueuedMessageFullText id={textId} text={line} quote={replyQuote} />
          ) : (
            <>
              {line ? (
                <p ref={measureLine} className="truncate text-sm text-foreground" title={line}>
                  {line}
                </p>
              ) : null}
              {replyQuote ? (
                <NativeChatReplyQuoteChip
                  quote={replyQuote}
                  className="mb-0"
                  measureExcerpt={measureQuote}
                />
              ) : null}
            </>
          )}
          {caption && !(expanded && pausedAction) ? (
            <p
              className={cn(
                'text-xs',
                // A paused caption is its way out: beside the text it keeps clear of the revealed tools,
                // and on a narrow dock it moves under the row, at its full width.
                pausedAction
                  ? `text-pretty [overflow-wrap:anywhere] ${QUEUED_PAUSED_CAPTION_WIDE} ${toolCount > 0 ? PAUSED_CAPTION_CLEAR_OF_TOOLS : ''}`
                  : 'truncate',
                returned ? 'text-destructive' : 'text-muted-foreground',
                paused.captionYieldsWhenNarrow && 'can-hover:pointer-fine:@max-[400px]:sr-only'
              )}
            >
              {attention && drag?.grip ? (
                <AlertCircle
                  className="mr-1 inline size-3.5 align-text-bottom text-destructive"
                  aria-hidden
                />
              ) : null}
              {pausedAction ? (
                <>
                  {reason ? `${reason} ` : null}
                  {pausedAction}
                </>
              ) : (
                caption
              )}
            </p>
          ) : null}
        </div>
        {/* Each glyph's own box spacing (an icon button's 5px, the image count's padding) sets the even
            rhythm. A 1px seam separates every target, the hover-revealed tools included: at a fractional x
            the browser hit-tests a point up to 1px left of a box, so flush targets each lose a sliver. */}
        <div className={cn('relative flex shrink-0 items-center gap-px', QUEUED_ROW_INSET_VAR)}>
          {toolCount > 0 ? (
            <div
              className={cn(
                'absolute inset-y-0 right-[calc(100%+1px)] flex items-center gap-px transition-opacity motion-reduce:transition-none',
                !busy && QUEUED_ROW_REVEAL
              )}
            >
              {editable ? (
                <QueuedMessageRowTool
                  label={t('components.native-chat.queuedMessages.editMessage', 'Edit message')}
                  disabled={busy || editDisabled}
                  onClick={onEdit}
                >
                  <Pencil className="size-3.5" />
                </QueuedMessageRowTool>
              ) : null}
              <QueuedMessageRowTool
                label={t('components.native-chat.queuedMessages.delete', 'Delete')}
                disabled={busy}
                onClick={onDelete}
              >
                <NativeChatPendingIcon pending={pending === 'delete'} className="size-3.5">
                  <Trash2 className="size-3.5" />
                </NativeChatPendingIcon>
              </QueuedMessageRowTool>
            </div>
          ) : null}
          {card.images ? (
            <QueuedMessageImageCount
              images={card.images}
              // 1px less after the digit, whose own side bearing already widens the gap to the chevron.
              className={cn(
                'h-6 rounded-md pr-[calc(var(--queued-row-inset)-1px)] pl-(--queued-row-inset)',
                QUEUED_ROW_TARGET
              )}
            />
          ) : null}
          {expanded ||
          clipped ||
          pausedAction ||
          (replyQuote && (quoteClipped || nativeChatReplySummaryOmits(replyQuote))) ? (
            <QueuedMessageExpandToggle
              expanded={expanded}
              controls={expanded ? textId : undefined}
              onToggle={() => setExpanded(!expanded)}
            />
          ) : null}
          {/* Every row keeps its own Steer at rest, since each sends that one message. A command never
              steers: its Send shows only while the agent is idle. */}
          {card.hold !== 'sending' && !card.waitsForAgent ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant={showsSteerShortcut ? 'queued-head-steer' : 'ghost'}
                  size="xs"
                  className="min-h-[24px] min-w-[24px]"
                  data-queued-message-send
                  onClick={onSteer}
                  disabled={steerHeld || busy}
                >
                  <NativeChatPendingIcon pending={pending === 'send'} className={STEER_GLYPH}>
                    {retries && drag?.grip ? (
                      <AlertCircle className={cn(STEER_GLYPH, 'text-destructive')} />
                    ) : (
                      <QueuedMessageSendNowIcon action={sendNow.action} className={STEER_GLYPH} />
                    )}
                  </NativeChatPendingIcon>
                  {retries
                    ? t('components.native-chat.queuedMessages.retry', 'Retry')
                    : sendNow.label}
                </Button>
              </TooltipTrigger>
              {/* Ends at Retry, so a long reason runs back over the row, not past the pane. */}
              <TooltipContent
                side="top"
                align="end"
                sideOffset={4}
                wrap="normal"
                className="max-w-64"
              >
                <span className="flex items-center gap-2">
                  <span>{retries ? paused.retryHint : sendNow.hint}</span>
                  {showsSteerShortcut ? (
                    <ShortcutKeyCombo keys={isMac ? ['⌘', '⇧', '⏎'] : ['Ctrl', 'Shift', 'Enter']} />
                  ) : null}
                </span>
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>
      {/* A narrow dock's paused caption: its way out at the row's full width, the reason for
          screen readers and on the opened card. */}
      {pausedAction && !expanded ? (
        <p
          className={cn(
            'text-xs text-destructive text-pretty [overflow-wrap:anywhere]',
            QUEUED_PAUSED_ROW_INDENT,
            QUEUED_PAUSED_CAPTION_NARROW
          )}
        >
          {reason ? <span className="sr-only">{`${reason} `}</span> : null}
          {pausedAction}
        </p>
      ) : null}
      {/* Opened, a paused card says why at the row's full width, under its tools, with the agent's
          own words behind Details. */}
      {expanded && pausedAction ? (
        <div className={cn('mt-1 space-y-1', QUEUED_PAUSED_ROW_INDENT)}>
          <p className="text-xs text-destructive text-pretty [overflow-wrap:anywhere]">
            {reason ? `${reason} ${pausedAction}` : pausedAction}
          </p>
          {pausedDetail ? (
            <NativeChatDetailsDisclosure
              summary={t('components.native-chat.notices.details', 'Details')}
              // The summary's own inset would sit it right of the reason above.
              summaryClassName="-mx-2"
            >
              {pausedDetail}
            </NativeChatDetailsDisclosure>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

// The tools' mask is clear 25px per tool plus its 16px fade (queuedRowToolsMask): a paused caption
// beside the text ends before it.
const PAUSED_CAPTION_CLEAR_OF_TOOLS =
  '[padding-right:calc(var(--queued-tools-width)+var(--spacing)*4+1px)]'

// Steer's glyphs start with their own blank edge: pulled in to the icon buttons' inset (from the
// button's 6px), the gap before them matches the row's other gaps.
const STEER_GLYPH = 'size-3 ml-[calc(var(--queued-row-inset)-var(--spacing)*1.5)]'
