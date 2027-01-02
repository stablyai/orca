import { NativeChatInterruptSendButton } from '@/components/native-chat/composer/controls/NativeChatInterruptSendButton'
import { QueuedMessageImageCount } from '@/components/native-chat/queue/NativeChatQueuedMessageImageCount'
import {
  NativeChatReplyQuoteChip,
  nativeChatReplySummaryOmits
} from '../composer/reply/NativeChatReplyQuoteChip'
import { nativeChatReplyQuoteOf } from '@/store/native-chat/replies/native-chat-reply-quote'
import type { QueuedMessageDragPresentation } from '@/components/native-chat/queue/NativeChatQueuedMessageRows'
import { useId, useState } from 'react'
import { AlertCircle, ListEnd } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  queuedMessageCardLine,
  queuedMessageCardNeedsAttention,
  queuedMessageCardOffersSend,
  queuedMessageReturnedNotice,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { ORCA_SENDER } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import { useOtherPersonTypist } from '@/components/native-chat/NativeChatTypedByTag'
import { QueuedMessageSender } from '@/components/native-chat/queue/NativeChatQueuedMessageSender'
import {
  QueuedMessageStopCommands,
  QueuedMessageSwitchBadge
} from '@/components/native-chat/queue/NativeChatQueuedMessageSwitchBadge'
import { queuedMessageCardSendNow } from '@/components/native-chat/queue/NativeChatQueuedMessageSendNow'
import { QueuedMessageSendButton } from '@/components/native-chat/queue/NativeChatQueuedMessageSendButton'
import type { QueuedMessagesPendingAction } from '@/components/native-chat/queue/use-structured-agent-session-queued-messages'
import { useNativeChatClippedLine } from '@/components/native-chat/queue/use-native-chat-clipped-line'
import {
  QUEUED_ROW_INSET_VAR,
  QUEUED_ROW_TARGET,
  QueuedMessageRowTools,
  queuedRowToolsStyle
} from '@/components/native-chat/queue/NativeChatQueuedMessageRowTools'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import {
  NativeChatQueuedMessageComposer,
  type QueuedEditAttachTarget
} from '@/components/native-chat/queue/editing/NativeChatQueuedMessageComposer'
import type { QueuedMessageInlineEditor } from '@/components/native-chat/queue/editing/native-chat-queued-edit-session'
import { nativeChatImageLabelCopy } from '@/components/native-chat/media/images/native-chat-image-label'
import { QueuedMessageFullText } from '@/components/native-chat/queue/NativeChatQueuedMessageFullText'
import { QueuedMessageExpandToggle } from '@/components/native-chat/queue/NativeChatQueuedMessageExpandToggle'

/** The visible caption under the text; the default waiting hold needs none. */
export function queuedMessageCardCaption(
  card: QueuedMessageCard,
  agentName?: string,
  statedFailures: readonly AgentSessionFailureFact[] = [],
  t: Translate = translate,
  agentWorking = false,
  executionHostId?: string
): string | null {
  switch (card.hold) {
    case 'returned': {
      const notice = queuedMessageReturnedNotice(
        card,
        card.returnedRejection?.kind === 'attachmentInvalid' && card.switchesTo
          ? structuredAgentLabel(card.switchesTo, executionHostId)
          : agentName,
        statedFailures
      )
      if (notice === null) {
        return null
      }
      return notice === 'withdrawn'
        ? t('components.native-chat.queuedMessages.withdrawnHold', 'Stopped before it was sent')
        : agentSessionWriteNoticeText(notice)
    }
    case 'paused':
      // Localize known pause markers; unknown newer-host markers fall back to a plain pause.
      if (card.pausedReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED) {
        if (card.automationRun && agentWorking) {
          return t(
            'components.native-chat.queuedMessages.couldNotSendRetryAfterTurn',
            "Couldn't send · retry after this turn"
          )
        }
        // Its Send shows only while the agent is idle; the words match what is on the card.
        return card.waitsForAgent
          ? t(
              'components.native-chat.queuedMessages.pausedSendFailedWaiting',
              "Couldn't send — press Send to retry once the agent finishes."
            )
          : t('components.native-chat.queuedMessages.couldNotSend', "Couldn't send")
      }
      return t('components.native-chat.queuedMessages.paused', 'Paused')
    case 'sending':
    case 'turn':
    case 'queue-paused':
      // Plainly queued; a paused queue's header row carries the why.
      return null
  }
}

export function NativeChatQueuedMessageCard({
  card,
  chatWorktreeId,
  executionHostId,
  agentName,
  statedFailures,
  showsSteerShortcut,
  agentWorking,
  steerInterrupts = false,
  steerHeld = false,
  hideSwitchBadge = false,
  pending = null,
  stopCommands,
  onSteer,
  onInterrupt,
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
  executionHostId?: string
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
  /** Hide the "Switches to <agent>" badge before any turn has started. */
  hideSwitchBadge?: boolean
  /** Disable the card during its own action or Clear all; spin only the pressed action. */
  pending?: QueuedMessagesPendingAction | null
  /** Set on the switch that only this chat's background commands hold. */
  stopCommands?: React.ComponentProps<typeof QueuedMessageStopCommands>
  onSteer: () => void
  /** Ends the running turn and sends this card next; absent where Steer is all there is. */
  onInterrupt?: () => void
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
  const agentsVersion = useHostStructuredAgentsVersion()
  const caption = recomputeOn([agentsVersion], () =>
    queuedMessageCardCaption(card, agentName, statedFailures, t, agentWorking, executionHostId)
  )
  const words =
    card.orca === 'bot-created'
      ? t('components.native-chat.botCreated.unnamed', 'Bot created')
      : card.orca === 'took-over' && card.text
        ? t('components.native-chat.tookOver', 'Took over {{workspace}}', { workspace: card.text })
        : queuedMessageCardLine(card, nativeChatImageLabelCopy(t))
  const unnamed =
    card.automationRun && !words
      ? t('components.native-chat.queuedMessages.automationSender', 'Automation')
      : ORCA_SENDER
  const cardText = card.orca ? words || unnamed : words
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
  const busy = pending !== null
  // Allow inspecting clipped text before acting; another agent may have authored the card.
  const [expanded, setExpanded] = useState(false)
  const [clipped, measureLine] = useNativeChatClippedLine(false)
  const [quoteClipped, measureQuote] = useNativeChatClippedLine(false)
  const textId = useId()
  const typist = useOtherPersonTypist(card.typist)
  const sender =
    card.from || (card.orca ? words && card.automationRun : card.itemOwner || typist) ? (
      <QueuedMessageSender card={card} typist={typist} chatWorktreeId={chatWorktreeId} />
    ) : card.orca && words ? (
      <div className="text-xs text-chat-foreground-faint">{ORCA_SENDER}</div>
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
  const switchBadge =
    !caption && card.switchesTo && !hideSwitchBadge ? (
      <QueuedMessageSwitchBadge
        agent={card.switchesTo}
        executionHostId={executionHostId}
        waitsForBackgroundTasks={card.waitsForBackgroundTasks === true}
      />
    ) : null
  const editable = card.hold !== 'sending' && !card.notEditable && onEdit !== undefined
  const toolCount = editable ? 2 : 1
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
          !busy &&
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
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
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
            expanded
              ? '[padding-right:var(--queued-tools-width)]'
              : busy
                ? '[mask-image:var(--queued-tools-mask)]'
                : 'group-hover/queued:[mask-image:var(--queued-tools-mask)] group-has-[:focus-visible]/queued:[mask-image:var(--queued-tools-mask)] [@media(hover:none)]:group-focus-within/queued:[mask-image:var(--queued-tools-mask)]'
          )}
          style={queuedRowToolsStyle(toolCount)}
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
          {caption ? (
            <p
              className={cn(
                'truncate text-xs',
                returned ? 'text-destructive' : 'text-muted-foreground',
                retries &&
                  queuedMessageCardOffersSend(card, agentWorking) &&
                  'can-hover:pointer-fine:@max-[400px]:sr-only'
              )}
            >
              {attention && drag?.grip ? (
                <AlertCircle
                  className="mr-1 inline size-3.5 align-text-bottom text-destructive"
                  aria-hidden
                />
              ) : null}
              {caption}
            </p>
          ) : card.waitsForBackgroundTasks ? null : (
            switchBadge
          )}
        </div>
        {/* Each glyph's own box spacing (an icon button's 5px, the image count's padding) sets the even
            rhythm. A 1px seam separates every target, the hover-revealed tools included: at a fractional x
            the browser hit-tests a point up to 1px left of a box, so flush targets each lose a sliver. */}
        <div className={cn('relative flex shrink-0 items-center gap-px', QUEUED_ROW_INSET_VAR)}>
          <QueuedMessageRowTools
            busy={busy}
            deleting={pending === 'delete'}
            editDisabled={editDisabled}
            onEdit={editable ? onEdit : undefined}
            onDelete={onDelete}
          />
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
          (replyQuote && (quoteClipped || nativeChatReplySummaryOmits(replyQuote))) ? (
            <QueuedMessageExpandToggle
              expanded={expanded}
              controls={expanded ? textId : undefined}
              onToggle={() => setExpanded(!expanded)}
            />
          ) : null}
          {onInterrupt && !returned && sendNow.action === 'steer' ? (
            <NativeChatInterruptSendButton
              queued
              disabled={steerHeld || busy}
              pending={pending === 'interrupt'}
              onPress={onInterrupt}
            />
          ) : null}
          {/* Every row keeps its own Steer at rest, since each sends that one message. A command
              never steers: its Send shows only while the agent is idle. */}
          {queuedMessageCardOffersSend(card, agentWorking) ? (
            <QueuedMessageSendButton
              sendNow={sendNow}
              failure={retries ? caption : null}
              sending={pending === 'send'}
              busy={busy}
              held={steerHeld}
              showsShortcut={showsSteerShortcut}
              showsFailureGlyph={Boolean(drag?.grip)}
              onSend={onSteer}
            />
          ) : null}
        </div>
      </div>
      {card.waitsForBackgroundTasks ? switchBadge : null}
      {stopCommands && switchBadge && !steerHeld ? (
        <QueuedMessageStopCommands key={stopCommands.stop.key} {...stopCommands} />
      ) : null}
    </li>
  )
}
