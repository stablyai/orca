// The owner's answer to an agent's question, in its Activity row: the agent's quick replies, the
// recommended one first and starred, an Other… field, and Send. The answer reaches only the agent that asked.
import React, { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { BotItemQuickReply } from '#shared/bots/items/bot-item-ask'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { BotItemQuickReplyRows } from '@/components/bots/items/questions/BotItemQuickReplyRows'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { answerOwnerQuestion } from '@/lib/owner-messages/owner-messages'
import {
  forgetQuestionDraft,
  keepQuestionDraft,
  questionDraft,
  questionDraftKey,
  rebaseQuestionDraft
} from './owner-question-drafts'

function changedText(t: Translate): string {
  return t(
    'activityInbox.questionChanged',
    'The agent changed this question. Read it again, then send; your text is kept.'
  )
}

function failureCode(failure: unknown): unknown {
  return typeof failure === 'object' && failure !== null && 'code' in failure ? failure.code : null
}

function changedRevision(failure: unknown): number | null {
  const data = failure instanceof RuntimeRpcCallError ? failure.response.error.data : null
  const revision =
    typeof data === 'object' && data !== null && 'revision' in data ? data.revision : null
  return typeof revision === 'number' ? revision : null
}

function refusalText(failure: unknown, t: Translate): string {
  const code = failureCode(failure)
  if (code === 'question_changed') {
    return changedText(t)
  }
  if (code === 'asker_unavailable') {
    return t(
      'activityInbox.askerUnavailable',
      'The agent that asked is no longer running here, so it cannot get your answer. The question stays open.'
    )
  }
  if (code === 'answer_conflict') {
    return t('activityInbox.answerConflict', 'This question was already answered or closed.')
  }
  if (code === 'host_disconnected') {
    return t('activityInbox.answerHostGone', 'This computer is no longer connected.')
  }
  return t('activityInbox.answerFailed', 'Could not send the answer.')
}

export function ActivityQuestionReplies({
  question,
  hostId
}: {
  question: OwnerMessage
  /** The computer that holds the question: only there does the asking agent run. */
  hostId: ExecutionHostId
}): React.JSX.Element {
  const t = useTranslate()
  const draftKey = questionDraftKey(hostId, question.id)
  const [text, setText] = useState(() => questionDraft(draftKey)?.text ?? '')
  // The wording the owner has read, or was told to read again; any later one is held back again.
  const [reviewed, setReviewed] = useState<number>(
    () => questionDraft(draftKey)?.revision ?? question.revision
  )
  const rows = useRef<HTMLDivElement | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const replies = useMemo<BotItemQuickReply[]>(
    () =>
      (question.replies?.options ?? []).map((option, index) => ({
        ...option,
        recommended: index === question.replies?.recommended
      })),
    [question.replies]
  )

  const changeText = (next: string): void => {
    setError(null)
    setText(next)
    keepQuestionDraft(draftKey, next, reviewed)
  }

  const send = (words: string): void => {
    const answer = words.trim()
    if (!answer || sending) {
      return
    }
    // An answer to another wording is held back, so the owner reads the new one first; never lowered,
    // so a row not yet showing the wording a refusal named does not warn again once it does.
    const acknowledged = Math.max(reviewed, question.revision)
    rebaseQuestionDraft(draftKey, acknowledged)
    setReviewed(acknowledged)
    if (reviewed !== question.revision) {
      setError(changedText(t))
      return
    }
    setSending(true)
    setError(null)
    answerOwnerQuestion(hostId, question, answer).then(
      () => forgetQuestionDraft(draftKey),
      (failure: unknown) => {
        setSending(false)
        if (failureCode(failure) === 'question_changed') {
          const told = changedRevision(failure) ?? question.revision
          rebaseQuestionDraft(draftKey, told)
          setReviewed(told)
        }
        setError(refusalText(failure, t))
      }
    )
  }

  return (
    <fieldset
      disabled={sending}
      className="mt-2 flex min-w-0 flex-col gap-1.5"
      aria-label={t('activityInbox.answerQuestion', 'Answer the question')}
    >
      {replies.length > 0 ? (
        <BotItemQuickReplyRows
          question={question.title}
          quickReplies={replies}
          sendDisabled={sending}
          rowsRef={rows}
          onPick={(reply, edit) => {
            if (!edit) {
              send(reply.label)
              return
            }
            changeText([text.trim(), reply.label].filter(Boolean).join(' '))
            // After the words are in the field, so the caret lands behind them.
            requestAnimationFrame(() => focusAtEnd(rows.current?.querySelector('textarea') ?? null))
          }}
          other={text}
          onOtherChange={changeText}
          onOther={(words) => {
            send(words)
            // The words stay until the answer is taken, so a refused send costs no retyping.
            return false
          }}
        />
      ) : (
        <AnswerField value={text} onChange={changeText} onSend={() => send(text)} />
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}

/** A question without quick replies: Enter sends (Shift+Enter breaks the line), as does Send. */
function AnswerField({
  value,
  onChange,
  onSend
}: {
  value: string
  onChange: (value: string) => void
  onSend: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        value={value}
        rows={2}
        className="min-h-14"
        placeholder={t('activityInbox.yourAnswer', 'Your answer…')}
        aria-label={t('activityInbox.yourAnswer', 'Your answer…')}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !isImeOwnedKeyboardEvent(event)) {
            event.preventDefault()
            onSend()
          }
        }}
      />
      <Button size="xs" className="self-end" disabled={!value.trim()} onClick={onSend}>
        {t('activityInbox.send', 'Send')}
      </Button>
    </div>
  )
}
