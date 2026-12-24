import type React from 'react'
import { QuiboAnswerAgent } from './QuiboAnswerAgent'
import { QuiboTicketMessages } from './QuiboTicketMessages'
import type { QuiboSourcedTicket } from './quibo-work-items'
import { useQuiboTicketComments } from './use-quibo-ticket-steps'

/** The agent's whole question, which the row only names, and the box to answer it. */
export function QuiboNeedsYouAnswer({
  ticket,
  syncedAt,
  state
}: {
  ticket: QuiboSourcedTicket
  syncedAt: string | null
  state: React.ComponentProps<typeof QuiboAnswerAgent>['state']
}): React.JSX.Element {
  const messages = useQuiboTicketComments(ticket, syncedAt)
  return (
    <div className="-mx-4 -mb-4">
      <QuiboTicketMessages messages={messages} all={false}>
        <QuiboAnswerAgent ticket={ticket} state={state} />
      </QuiboTicketMessages>
    </div>
  )
}
