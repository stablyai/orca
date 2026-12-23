import { useEffect, useMemo, useState } from 'react'
import type { QuiboTicketSteps } from '../../../../shared/quibo/ticket-steps'
import { getQuiboTicketStepsRpc } from './quibo-ticket-steps-client'
import type { QuiboSourcedTicket } from './quibo-work-items'

/** The ticket's workflow steps. Null while they are read, or when it has none to read. */
export function useQuiboTicketSteps(
  ticket: QuiboSourcedTicket | null,
  /** Changes with each poll of the ticket's computer. */
  syncedAt: string | null
): QuiboTicketSteps | null {
  const source = ticket?.source
  // Why: status polls rebuild the target object, which must not count as another question.
  const environmentId = source?.target.kind === 'environment' ? source.target.environmentId : null
  const orgName = source?.orgName
  const ticketId = ticket?.id
  const workflowName = ticket?.workflowName
  const question = useMemo(
    () => (orgName && ticketId && workflowName ? { orgName, ticketId, workflowName } : null),
    [orgName, ticketId, workflowName]
  )
  const [answer, setAnswer] = useState<{ question: object; steps: QuiboTicketSteps } | null>(null)

  useEffect(() => {
    if (!question) {
      return
    }
    let current = true
    void getQuiboTicketStepsRpc(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      question
    ).then((steps) => current && setAnswer({ question, steps }))
    return () => {
      current = false
    }
  }, [question, environmentId, syncedAt])

  return question && answer?.question === question ? answer.steps : null
}
