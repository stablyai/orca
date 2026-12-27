import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { nativeChatQuestionOptionLabel } from '#shared/native-chat/input/questions/native-chat-question-option-label'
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
  type NativeChatReceiptAnswer,
  type NativeChatResolvedPrompt
} from '../../../../../shared/native-chat/input/questions/native-chat-resolution-receipt'

function ReceiptOptions({
  choices
}: {
  choices: NonNullable<NativeChatReceiptAnswer['choices']>
}): React.JSX.Element {
  const t = useTranslate()
  const selected = new Set(choices.selectedIds)
  return (
    <ul className="my-1 space-y-1">
      {choices.options.map((option) => {
        const checked = selected.has(option.id)
        const { shown, recommended } = nativeChatQuestionOptionLabel(option.label)
        return (
          <li
            key={option.id}
            className={cn(
              'relative rounded-md py-1 pe-2 ps-6 [overflow-wrap:anywhere]',
              checked && 'bg-foreground/5 text-chat-foreground'
            )}
          >
            {checked ? (
              <>
                <Check className="absolute start-1 top-1.5 size-3.5" aria-hidden />
                <span className="sr-only">{t('resourceManager.pty.selected', 'Selected')} </span>
              </>
            ) : null}
            <span className="font-medium">{shown}</span>
            {recommended ? (
              <span className="ms-2 text-chat-foreground-faint">
                {t('components.native-chat.question.recommended', 'Recommended')}
              </span>
            ) : null}
            {option.description ? (
              <p className="whitespace-pre-wrap text-chat-foreground-faint">{option.description}</p>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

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
  const renderAnswers = (expanded: boolean) =>
    nativeChatReceiptAnswers(body, sayNativeChatApprovalTranslated, expanded).map((answer) => {
      const heading = nativeChatReceiptAnswerHeading(subject, answer)
      const attachmentOnly = answer.answer === '' && answer.attachments !== undefined
      return (
        <div
          key={answer.key}
          className={expanded ? 'space-y-1 py-1 ps-5.5 text-sm text-chat-foreground' : undefined}
        >
          {heading ? <NativeChatQuestionText content={heading} /> : null}
          {answer.choices?.options.length ? <ReceiptOptions choices={answer.choices} /> : null}
          <p
            hidden={!expanded && attachmentOnly}
            className={cn('whitespace-pre-wrap break-words', !expanded && 'line-clamp-3')}
          >
            {answer.choices?.skipped ? (
              t('components.native-chat.taskList.skipped', 'Skipped')
            ) : (
              <>
                {body.kind === 'question' && answer.answer !== null ? (
                  <span className="me-1.5 font-medium text-chat-foreground">
                    {t('components.native-chat.needsYou.answered', 'Answered')}
                  </span>
                ) : null}
                {answer.answer === '' && !attachmentOnly
                  ? t(
                      'components.native-chat.receipt.emptyAnswer',
                      NATIVE_CHAT_RECEIPT_COPY.emptyAnswer
                    )
                  : (answer.answer ??
                    t(
                      'components.native-chat.receipt.unavailable',
                      NATIVE_CHAT_RECEIPT_COPY.unavailable
                    ))}
              </>
            )}
          </p>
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
    })
  return (
    <div
      className="space-y-1 border-l border-border pl-3 text-xs text-chat-foreground-faint"
      data-native-chat-receipt={body.kind}
    >
      {body.kind === 'question' ? (
        <NativeChatAwaitingInputRow
          pending={false}
          subject={subject}
          disclosureKey={askDisclosureKey}
          listsQuestions={resolution.state !== 'resolved'}
          renderAnswers={resolution.state === 'resolved' ? renderAnswers : undefined}
        />
      ) : (
        <div className="font-medium">{title}</div>
      )}
      {body.kind === 'approval' && body.detail ? (
        <p className="line-clamp-3 whitespace-pre-wrap break-words">{body.detail}</p>
      ) : null}
      {body.kind === 'approval' ? renderAnswers(false) : null}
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
