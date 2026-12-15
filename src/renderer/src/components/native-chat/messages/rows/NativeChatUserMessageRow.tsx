import { useContext } from 'react'
import { NativeChatSetupButton } from '../../host-access/NativeChatSetupButton'
import { NativeChatTranscriptSignInNotice } from '../../host-access/NativeChatSignInRow'
import { NativeChatUserBubble } from './NativeChatUserBubble'
import { Clock, Goal, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { AUTOMATION_RESULT_NOTE_COPY } from '../../../../../../shared/bots/bot-automation-result-note'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { isNativeChatTemporaryUserMessage } from '../../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatDeliveryNotice } from './NativeChatMessageRow'
import { NativeChatRewindAction } from '../actions/NativeChatRewindAction'
import { NativeChatUserForkAction } from '../actions/NativeChatUserForkAction'
import type { NativeChatRewindSurface } from '../actions/use-native-chat-rewind-host'
import { NativeChatUserMessageBody } from './NativeChatUserMessageBody'
import { NativeChatCopyButton } from '../actions/NativeChatCopyButton'
import { NativeChatReplyAction } from '../actions/NativeChatReplyAction'
import { NativeChatReplyQuoteChip } from '../../composer/reply/NativeChatReplyQuoteChip'
import { nativeChatReplyQuoteOf } from '../../composer/reply/native-chat-reply-quote'
import { NativeChatMessageTimestamp } from './NativeChatMessageTimestamp'
import { useFoldedIntoBotRequest } from '../../bot-request-folded-mail'
import { NATIVE_CHAT_ROW_LANDING_RING } from './native-chat-row-landing-ring'
import { NativeChatBotFindUnfoldedContext } from '../../viewport/find/native-chat-find-query'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'
import { NativeChatAgentMessageSenders } from '../agent-senders/NativeChatAgentMessageSenders'
import { NativeChatConnectorAskerTag } from '../../NativeChatConnectorAskerTag'
import { NativeChatTypedByTag, useOtherPersonTypist } from '../../NativeChatTypedByTag'
import {
  NativeChatSlackMirrorPostLine,
  NativeChatSlackMirrorTag,
  useNativeChatSlackMirrorPost
} from '../../slack-mirror/NativeChatSlackMirrorPost'
import { NativeChatConnectorNoAccessNote } from '../../NativeChatConnectorNoAccessNote'
import { nativeChatHostDetailText } from '../notices/native-chat-host-detail-text'
import { NativeChatDetailsDisclosure } from '../diagnostics/NativeChatProviderDetails'
import { NativeChatImageAttachments } from '../../media/images/NativeChatImageAttachments'
import { NativeChatMarkdownImageOwnerContext } from '../../media/images/native-chat-markdown-image-owner'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import type { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'

const USER_META_REVEAL =
  'transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100'

/** Copy, time and rewind reveal on hover; a send still in flight keeps no rewind. Image-only prompts offer no text copy. */
function UserMessageMeta({
  markdown,
  messageId,
  timestamp,
  replyable,
  rewind,
  forkItemId
}: {
  markdown: string
  messageId: string
  timestamp: number | null
  /** Delivered, so its id is the message's own: a sending or not-sent row's id goes away. */
  replyable: boolean
  rewind?: { itemId: string; surface: NativeChatRewindSurface }
  /** Your message's journal item, so Fork can copy the chat up to just before it. */
  forkItemId?: string
}): React.JSX.Element {
  return (
    <div
      // Hover-only, so find skips it.
      data-native-chat-find-skip
      className={cn('mt-0.5 flex h-6 select-none items-center gap-1', USER_META_REVEAL)}
    >
      {markdown ? <NativeChatCopyButton text={markdown} /> : null}
      {markdown && replyable ? (
        <NativeChatReplyAction source={{ messageId, author: 'user', text: markdown }} />
      ) : null}
      <NativeChatMessageTimestamp timestamp={timestamp} focusable />
      {rewind ? <NativeChatRewindAction itemId={rewind.itemId} rewind={rewind.surface} /> : null}
      {forkItemId ? <NativeChatUserForkAction itemId={forkItemId} text={markdown} /> : null}
    </div>
  )
}

function PendingUserBubbleContent({
  messageId,
  prose,
  markdown,
  shownMarkdown,
  drawn,
  replyQuote,
  structuredAttachments,
  runtimeContext,
  onRefolded
}: {
  messageId: string
  prose: ReturnType<typeof deriveNativeChatRowContent>['prose']
  markdown: string
  shownMarkdown: string
  drawn?: string
  replyQuote: ReturnType<typeof nativeChatReplyQuoteOf>
  structuredAttachments: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  onRefolded: () => void
}): React.JSX.Element {
  const sessionId = useContext(NativeChatMarkdownImageOwnerContext)?.sessionId
  const stagedScope = sessionId ? structuredAgentSessionDraftScopeKey(sessionId) : null
  return markdown ? (
    <>
      <NativeChatImageAttachments
        blocks={prose}
        runtimeContext={runtimeContext}
        stagedScope={stagedScope}
        enablePreview={runtimeContext !== undefined}
      />
      {replyQuote ? <NativeChatReplyQuoteChip quote={replyQuote} /> : null}
      <NativeChatUserMessageBody
        messageId={messageId}
        markdown={shownMarkdown}
        drawnMarkdown={drawn}
        structuredAttachments={structuredAttachments}
        runtimeContext={runtimeContext}
        stagedScope={stagedScope}
        onRefolded={onRefolded}
      />
    </>
  ) : (
    <NativeChatImageAttachments
      blocks={prose}
      runtimeContext={runtimeContext}
      stagedScope={stagedScope}
      enablePreview={runtimeContext !== undefined}
    />
  )
}

export function NativeChatUserMessageRow({
  message,
  markdown,
  prose,
  rowRef,
  onRefolded,
  runtimeContext,
  structuredAttachments = false,
  rewind,
  deliveryNotice
}: {
  message: NativeChatMessage
  markdown: string
  prose: ReturnType<typeof deriveNativeChatRowContent>['prose']
  rowRef: React.RefObject<HTMLDivElement | null>
  onRefolded: () => void
  structuredAttachments?: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  rewind?: NativeChatRewindSurface
  deliveryNotice?: NativeChatDeliveryNotice
}): React.JSX.Element {
  const t = useTranslate()
  // Agent-authored input belongs to the turn but uses a left-aligned sender row instead of the person’s bubble.
  const from = message.from
  const sending = deliveryNotice?.sending === true
  const temporary = isNativeChatTemporaryUserMessage(message)
  // Only the transcript's own message keeps its id: a pending send or launch prompt loses it on
  // settling, with or without a delivery notice, and so does a sending or not-sent row.
  const replyable = deliveryNotice === undefined && !temporary
  const slackPost = useNativeChatSlackMirrorPost(message.id)
  const typist = useOtherPersonTypist(message.typist)
  // A bot request's answer shows on its card, not as a mailbox pointer.
  const folded = useFoldedIntoBotRequest(from)
  const unfoldedForFind = useContext(NativeChatBotFindUnfoldedContext)
  // A Slack message draws its markup; copy keeps `markdown`, its readable form.
  const drawn = message.drawnMarkdown
  if (folded && !unfoldedForFind) {
    return <div ref={rowRef} hidden />
  }
  // The quote a reply carries is for the agent; the user sees it as one compact line. Orca never
  // writes one into a connector asker's words, so text shaped like it there shows as typed.
  const replyQuote = from || message.asker ? null : nativeChatReplyQuoteOf(markdown)
  const shownMarkdown = replyQuote?.rest ?? markdown
  const rewindAction = rewind && !sending ? { itemId: message.id, surface: rewind } : undefined
  const forkItemId = message.source === 'transcript' && !sending ? message.id : undefined
  const showsMeta =
    !from &&
    !(sending && deliveryNotice?.text !== undefined) &&
    (Boolean(markdown) ||
      message.timestamp !== null ||
      rewindAction !== undefined ||
      forkItemId !== undefined)
  return (
    <div
      ref={rowRef}
      // Read by the context menu: only rows showing the hover copy or rewind offer them there.
      data-native-chat-message-id={markdown ? message.id : undefined}
      data-native-chat-message-author={from ? undefined : 'user'}
      // Read by the context menu, so it offers Reply only where the row's own Reply shows.
      data-native-chat-reply-unavailable={from || replyable ? undefined : ''}
      data-native-chat-rewind-item={rewind && !sending ? message.id : undefined}
      data-native-chat-slack-posted={slackPost?.state === 'posted' ? message.id : undefined}
      className={cn(
        'group relative flex flex-col gap-0.5',
        NATIVE_CHAT_ROW_LANDING_RING,
        from ? 'items-start' : 'items-end'
      )}
    >
      {!from && message.asker ? <NativeChatConnectorAskerTag asker={message.asker} /> : null}
      {!from && !message.asker && (message.itemOwner || typist || slackPost?.state === 'posted') ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5">
          {message.itemOwner ? (
            <NativeChatAgentMessageSenders
              itemOwner={message.itemOwner}
              chatWorktreeId={runtimeContext?.worktreeId ?? null}
              target={runtimeContext?.target}
              queued
            />
          ) : null}
          {typist ? <NativeChatTypedByTag typist={typist} /> : null}
          {slackPost?.state === 'posted' ? (
            <NativeChatSlackMirrorTag nameless={typist !== undefined} />
          ) : null}
        </div>
      ) : null}
      {message.asker?.noAccess ? (
        <NativeChatConnectorNoAccessNote messageId={message.id} asker={message.asker} />
      ) : null}
      {from ? (
        <NativeChatAgentMessageCard
          message={message}
          from={from}
          textAttachmentContent={structuredAttachments ? markdown : undefined}
          runtimeContext={runtimeContext}
          onRefolded={onRefolded}
        />
      ) : (
        <NativeChatUserBubble className="select-text">
          {temporary ? (
            <PendingUserBubbleContent
              messageId={message.id}
              prose={prose}
              markdown={markdown}
              shownMarkdown={shownMarkdown}
              drawn={drawn}
              replyQuote={replyQuote}
              structuredAttachments={structuredAttachments}
              runtimeContext={runtimeContext}
              onRefolded={onRefolded}
            />
          ) : markdown ? (
            <>
              <NativeChatImageAttachments
                blocks={prose}
                runtimeContext={runtimeContext}
                enablePreview={runtimeContext !== undefined}
              />
              {replyQuote ? <NativeChatReplyQuoteChip quote={replyQuote} /> : null}
              <NativeChatUserMessageBody
                messageId={message.id}
                markdown={shownMarkdown}
                drawnMarkdown={drawn}
                structuredAttachments={structuredAttachments}
                runtimeContext={runtimeContext}
                onRefolded={onRefolded}
              />
            </>
          ) : (
            <NativeChatImageAttachments
              blocks={prose}
              runtimeContext={runtimeContext}
              enablePreview={runtimeContext !== undefined}
            />
          )}
        </NativeChatUserBubble>
      )}
      {message.sentAs === 'goal' ? (
        <div className="flex items-center gap-1 text-xs text-chat-foreground-faint">
          <Goal className="size-3" aria-hidden />
          <span>{t('components.native-chat.goal.sentAsGoal', 'Sent as goal')}</span>
        </div>
      ) : null}
      {message.automationResultsCarried ? (
        <p className="text-2xs text-chat-foreground-faint">
          {message.automationResultsCarried === 1
            ? t(
                'components.native-chat.automationResult.sentWithOne',
                AUTOMATION_RESULT_NOTE_COPY.sentWithOne
              )
            : t(
                'components.native-chat.automationResult.sentWithMany',
                AUTOMATION_RESULT_NOTE_COPY.sentWithMany,
                { count: message.automationResultsCarried }
              )}
        </p>
      ) : null}
      {!from && message.unreadSteer ? (
        <NativeChatDeliveryLine
          notice={{
            waiting: true,
            text: t('components.native-chat.steer.unread', 'Waiting to be read')
          }}
          rowId={message.id}
        />
      ) : null}
      {!from && message.notAnswered ? (
        <p className="text-2xs text-chat-foreground-faint">
          {message.notAnswered === 'stop'
            ? t('components.native-chat.steer.notAnsweredStop', 'Not answered before Stop')
            : t('components.native-chat.steer.notAnswered', 'Not answered')}
        </p>
      ) : null}
      {showsMeta ? (
        <UserMessageMeta
          markdown={markdown}
          messageId={message.id}
          timestamp={message.timestamp}
          replyable={replyable}
          {...(rewindAction ? { rewind: rewindAction } : {})}
          {...(forkItemId ? { forkItemId } : {})}
        />
      ) : null}
      {from ? null : <NativeChatSlackMirrorPostLine itemId={message.id} post={slackPost} />}
      {deliveryNotice?.text !== undefined && deliveryNotice.signIn ? (
        <NativeChatTranscriptSignInNotice
          agentName={deliveryNotice.signIn.agentName}
          account={deliveryNotice.signIn.account}
          rowId={message.id}
          sent
          className="max-w-[85%]"
          fallback={() => <NativeChatDeliveryLine notice={deliveryNotice} rowId={message.id} />}
        />
      ) : deliveryNotice?.text !== undefined ? (
        <NativeChatDeliveryLine notice={deliveryNotice} rowId={message.id} />
      ) : null}
      {deliveryNotice?.detail ? (
        <div className="max-w-[85%]">
          <NativeChatDetailsDisclosure
            summary={t('components.native-chat.notices.details', 'Details')}
          >
            {nativeChatHostDetailText(deliveryNotice.detail, t)}
          </NativeChatDetailsDisclosure>
        </div>
      ) : null}
    </div>
  )
}

/** A refused send's words, under its message. */
function NativeChatDeliveryLine({
  notice,
  rowId
}: {
  notice: Extract<NativeChatDeliveryNotice, { text: string }>
  rowId: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className={cn(
        'flex max-w-[85%] flex-wrap items-center gap-2 text-2xs',
        notice.waiting ? 'gap-1.5 text-chat-foreground-faint' : 'text-destructive/80'
      )}
    >
      {notice.waiting ? <Clock className="size-3 shrink-0" aria-hidden /> : null}
      <span className="min-w-0 [overflow-wrap:anywhere]">{notice.text}</span>
      <NativeChatSetupButton failureKind={notice.failureKind} rowId={rowId} />
      {notice.onRetry ? (
        <Button type="button" variant="ghost" size="xs" onClick={notice.onRetry}>
          <RotateCw className="size-3" aria-hidden />
          {t('common.retry', 'Retry')}
        </Button>
      ) : null}
      {notice.onSend ? (
        <Button type="button" variant="ghost" size="xs" onClick={notice.onSend}>
          {t('components.native-chat.queuedMessages.send', 'Send')}
        </Button>
      ) : null}
      {notice.onSendAgain ? (
        <Button type="button" variant="ghost" size="xs" onClick={notice.onSendAgain}>
          {t('components.native-chat.sharedHeld.sendAgain', 'Send again')}
        </Button>
      ) : null}
      {notice.onEdit ? (
        <Button type="button" variant="ghost" size="xs" onClick={notice.onEdit}>
          {t('components.native-chat.editDeliveryNotice', 'Edit')}
        </Button>
      ) : null}
      {notice.onDismiss ? (
        <Button type="button" variant="ghost" size="xs" onClick={notice.onDismiss}>
          {t('components.native-chat.dismissDeliveryNotice', 'Dismiss')}
        </Button>
      ) : null}
    </div>
  )
}
