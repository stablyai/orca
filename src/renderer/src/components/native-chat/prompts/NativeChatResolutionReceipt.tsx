import { cn } from '@/lib/class-names'
import { NativeChatQuestionText } from './NativeChatQuestionText'
import { NativeChatQuestionAttachmentChips } from './NativeChatQuestionAttachments'
import { NativeChatImageAttachments } from '../media/images/NativeChatImageAttachments'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { isAgentInlineImagePath } from '../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatMessageTimestamp } from '../messages/rows/NativeChatMessageTimestamp'
import { NativeChatAwaitingInputRow } from './NativeChatAwaitingInputRow'
import { NativeChatUrlRequestReceipt } from './NativeChatUrlRequest'
import {
  isPlanApprovalSubject,
  urlApprovalProgress
} from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import { NativeChatApprovalRecord } from './NativeChatApprovalRecord'
import { ownApprovalRecordLine } from './native-chat-approval-record'
import { sayNativeChatApprovalTranslated } from './native-chat-interactive-prompt'
import { approvalJournalTitle } from '../../../../../shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import {
  NATIVE_CHAT_RECEIPT_COPY,
  nativeChatReceiptAnswerHeading,
  nativeChatReceiptAnswers,
  nativeChatReceiptDevice,
  nativeChatReceiptSubject,
  type NativeChatResolvedPrompt
} from '../../../../../shared/native-chat/input/questions/native-chat-resolution-receipt'

export function NativeChatResolutionReceipt({
  body,
  disclosureId,
  awaiting = true,
  runtimeContext
}: {
  body: NativeChatResolvedPrompt
  runtimeContext?: RuntimeFileOperationArgs | null
  /** Message this receipt stands in for; keys the question row's disclosure. */
  disclosureId?: string
  /** False once the prompting agent ends: report the pending question without implying anyone still waits. */
  awaiting?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const askDisclosureKey = disclosureId === undefined ? undefined : `ask:${disclosureId}`
  const subject = nativeChatReceiptSubject(body)
  if (body.resolution.state === 'pending') {
    return body.kind === 'question' ? (
      <NativeChatAwaitingInputRow
        subject={subject}
        pending={awaiting}
        disclosureKey={askDisclosureKey}
      />
    ) : null
  }
  const urlProgress = body.kind === 'approval' ? urlApprovalProgress(body) : null
  if (body.kind === 'approval' && urlProgress) {
    return <NativeChatUrlRequestReceipt body={body} {...urlProgress} />
  }
  // A plan review keeps its full receipt: the plan is what was answered.
  if (body.kind === 'approval' && !isPlanApprovalSubject(body.subject)) {
    return <NativeChatApprovalRecord line={ownApprovalRecordLine(body, t)} />
  }
  const { resolution } = body
  const device = nativeChatReceiptDevice(resolution, {
    current: t('components.native-chat.receipt.thisComputer', 'this computer'),
    computer: t('components.native-chat.receipt.computer', 'the computer'),
    unknown: t('components.native-chat.receipt.otherDevice', 'another device')
  })
  const title =
    body.kind === 'approval'
      ? (body.displayName ?? approvalJournalTitle(body, sayNativeChatApprovalTranslated))
      : body.question
  // Non-empty only once resolved, and then each question is listed with its answer.
  const answers = nativeChatReceiptAnswers(body, sayNativeChatApprovalTranslated)
  const hasQuestionAnswer =
    body.kind === 'question' &&
    answers.some((answer) => answer.answer || answer.attachments?.length)
  return (
    <div
      className={cn(
        'space-y-1 text-xs text-chat-foreground-faint',
        hasQuestionAnswer
          ? 'border-s-2 border-status-warning bg-status-warning-background px-3 py-2'
          : 'border-l border-border pl-3'
      )}
      data-native-chat-receipt={body.kind}
    >
      {body.kind === 'question' ? (
        <NativeChatAwaitingInputRow
          pending={false}
          subject={subject}
          disclosureKey={askDisclosureKey}
          listsQuestions={answers.length === 0}
        />
      ) : (
        <div className="font-medium">{title}</div>
      )}
      {body.kind === 'approval' && body.detail ? (
        <p className="line-clamp-3 whitespace-pre-wrap break-words">{body.detail}</p>
      ) : null}
      {answers.map((answer) => {
        const heading = nativeChatReceiptAnswerHeading(subject, answer)
        return (
          <div key={answer.key}>
            {heading ? <NativeChatQuestionText content={heading} /> : null}
            {body.kind === 'question' && answer.answer ? (
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span>
                  {resolution.resolvedByDevice?.kind === 'current'
                    ? t('components.native-chat.receipt.yourAnswer', 'Your answer')
                    : t('components.native-chat.receipt.answer', 'Answer')}
                </span>
                <p className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words text-sm font-medium text-chat-foreground">
                  {answer.answer}
                </p>
              </div>
            ) : (
              <p
                hidden={answer.answer === '' && answer.attachments !== undefined}
                className="line-clamp-3 whitespace-pre-wrap break-words"
              >
                {answer.answer === ''
                  ? t(
                      'components.native-chat.receipt.emptyAnswer',
                      NATIVE_CHAT_RECEIPT_COPY.emptyAnswer
                    )
                  : (answer.answer ??
                    t(
                      'components.native-chat.receipt.unavailable',
                      NATIVE_CHAT_RECEIPT_COPY.unavailable
                    ))}
              </p>
            )}
            {answer.attachments ? (
              <>
                <NativeChatImageAttachments
                  className="py-1"
                  blocks={answer.attachments
                    .filter(isAgentInlineImagePath)
                    .map((path) => ({ type: 'image-ref' as const, path }))}
                  runtimeContext={runtimeContext}
                />
                <NativeChatQuestionAttachmentChips
                  className="py-1"
                  files={answer.attachments
                    .filter((path) => !isAgentInlineImagePath(path))
                    .map((path) => ({ id: path, path }))}
                />
              </>
            ) : null}
          </div>
        )
      })}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>
          {resolution.state === 'cancelled'
            ? t('components.native-chat.receipt.cancelled', NATIVE_CHAT_RECEIPT_COPY.cancelled)
            : t('components.native-chat.receipt.resolved', NATIVE_CHAT_RECEIPT_COPY.resolved)}
        </span>
        {resolution.resolvedBy ? (
          <span>
            {resolution.state === 'cancelled'
              ? t(
                  'components.native-chat.receipt.cancelledBy',
                  NATIVE_CHAT_RECEIPT_COPY.cancelledBy,
                  { device }
                )
              : t('components.native-chat.receipt.resolver', NATIVE_CHAT_RECEIPT_COPY.resolver, {
                  device
                })}
          </span>
        ) : null}
        <NativeChatMessageTimestamp timestamp={resolution.resolvedAt} />
      </div>
    </div>
  )
}
