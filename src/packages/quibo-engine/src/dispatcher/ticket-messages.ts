import type { Actor, EngineContext, Id } from '../contracts'
import { cleanReport } from './stop-report'

const MAX_ANSWERS = 5
const MESSAGE_CHARS = 4_000

/** What people wrote on the ticket, each after the message it answers; null when nobody wrote. */
export async function messagesFromPeople(
  { tickets }: EngineContext,
  actor: Actor,
  ticketId: Id
): Promise<string | null> {
  const [messages, events] = await Promise.all([
    tickets.comments(actor, ticketId),
    tickets.history(actor, ticketId)
  ])
  const byPerson = new Set(
    events
      .filter(({ type, author }) => type === 'ticket.commented' && author.kind === 'person')
      .map(({ data }) => data.messageId)
  )
  const answers = messages.flatMap(({ id }, at) => (byPerson.has(id) ? [at] : []))
  const shown = new Set(answers.slice(-MAX_ANSWERS).flatMap((at) => [at - 1, at]))
  const lines = messages.flatMap(({ id, body }, at) =>
    shown.has(at)
      ? [`${byPerson.has(id) ? 'A person' : 'Quibo'} wrote:\n${cleanReport(body, MESSAGE_CHARS)}`]
      : []
  )
  return lines.length ? lines.join('\n\n') : null
}
