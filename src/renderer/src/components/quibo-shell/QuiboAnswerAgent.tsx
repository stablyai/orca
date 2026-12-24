import type React from 'react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { QUIBO_MAX_ANSWER_CHARS } from '../../../../shared/rpc-contract/quibo/control-room-params'
import type { QuiboSourcedTicket } from './quibo-work-items'
import type { QuiboShellState } from './use-quibo-shell-state'

/** Answers the agent of a ticket that waits for its owner, and lets the ticket go on. */
export function QuiboAnswerAgent({
  ticket,
  state
}: {
  ticket: QuiboSourcedTicket
  state: Pick<QuiboShellState, 'busyActionId' | 'actionNotice' | 'answerTicket'>
}): React.JSX.Element {
  const t = useTranslate()
  const hintId = useId()
  const [text, setText] = useState('')
  const [failed, setFailed] = useState(false)
  const sending = state.busyActionId === ticket.key
  const answer = text.trim()
  const label = t('quibo.shell.answer.label', 'Your answer')
  return (
    <form
      data-testid="quibo-answer-agent"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (answer && !sending) {
          void state.answerTicket(ticket, answer).then((sent) => {
            setFailed(!sent)
            if (sent) {
              setText('')
            }
          })
        }
      }}
    >
      <Textarea
        aria-label={label}
        aria-describedby={hintId}
        placeholder={label}
        maxLength={QUIBO_MAX_ANSWER_CHARS}
        value={text}
        readOnly={sending}
        onChange={(event) => setText(event.target.value)}
      />
      {failed && !sending && state.actionNotice ? (
        <p role="alert" className="text-xs break-words text-destructive">
          {state.actionNotice}
        </p>
      ) : null}
      <div className="flex items-start justify-between gap-3">
        <p id={hintId} className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.answer.hint',
            'A new agent goes on from the work so far, with your answer. To talk to the same agent, open it.'
          )}
        </p>
        <Button type="submit" size="xs" className="h-7" disabled={!answer || sending}>
          {sending
            ? t('quibo.shell.answer.sending', 'Sending…')
            : t('quibo.shell.answer.send', 'Send answer')}
        </Button>
      </div>
    </form>
  )
}
