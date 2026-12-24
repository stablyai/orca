import { useEffect, useMemo, useState } from 'react'
import type { QuiboTicketComments } from '../../../../shared/quibo/ticket-comments'
import type { QuiboTicketSteps } from '../../../../shared/quibo/ticket-steps'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getQuiboTicketCommentsRpc, getQuiboTicketStepsRpc } from './quibo-ticket-steps-client'
import type { QuiboSourcedTicket } from './quibo-work-items'

/** What the ticket's computer answers. Null while it is read, or without a question. */
function useTicketAnswer<Question extends object, Answer>(
  ticket: QuiboSourcedTicket | null,
  question: Question | null,
  /** Changes with each poll of the ticket's computer. */
  syncedAt: string | null,
  read: (target: RuntimeClientTarget, question: Question) => Promise<Answer>
): Answer | null {
  const target = ticket?.source?.target
  // Why: status polls rebuild the target object, which must not count as another question.
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const [answer, setAnswer] = useState<{ question: Question; answer: Answer } | null>(null)

  useEffect(() => {
    if (!question) {
      return
    }
    let current = true
    void read(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      question
    ).then((found) => current && setAnswer({ question, answer: found }))
    return () => {
      current = false
    }
  }, [question, environmentId, syncedAt, read])

  return question && answer?.question === question ? answer.answer : null
}

/** The ticket's workflow steps. Null while they are read, or when it has none to read. */
export function useQuiboTicketSteps(
  ticket: QuiboSourcedTicket | null,
  syncedAt: string | null
): QuiboTicketSteps | null {
  const orgName = ticket?.source?.orgName
  const ticketId = ticket?.id
  const workflowName = ticket?.workflowName
  const question = useMemo(
    () => (orgName && ticketId && workflowName ? { orgName, ticketId, workflowName } : null),
    [orgName, ticketId, workflowName]
  )
  return useTicketAnswer(ticket, question, syncedAt, getQuiboTicketStepsRpc)
}

export function useQuiboTicketComments(
  ticket: QuiboSourcedTicket | null,
  syncedAt: string | null
): QuiboTicketComments | null {
  const orgName = ticket?.source?.orgName
  const ticketId = ticket?.id
  const question = useMemo(
    () => (orgName && ticketId ? { orgName, ticketId } : null),
    [orgName, ticketId]
  )
  return useTicketAnswer(ticket, question, syncedAt, getQuiboTicketCommentsRpc)
}
