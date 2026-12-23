import { EngineError, type Ticket } from '../contracts'

export type NewTicketLaunch = {
  ticket: Ticket
  /** What the engine said when the launch was taken but nothing started. */
  notStarted: string | null
  /** The launch failed; the ticket was created all the same. */
  refused: EngineError | null
}

/** The normal launch right after creating. It never throws, or the caller might create it again. */
export async function launchNewTicket(
  created: Ticket,
  launch: () => Promise<string | null>,
  read: () => Promise<Ticket>
): Promise<NewTicketLaunch> {
  let notStarted: string | null = null
  let refused: EngineError | null = null
  try {
    notStarted = await launch()
  } catch (error) {
    refused = error instanceof EngineError ? error : new EngineError('invalid', 'The launch failed')
  }
  const ticket = await read().catch(() => created)
  // With Auto-start on it may already have started by itself, and then the launch finds it busy.
  return ticket.status === 'running'
    ? { ticket, notStarted: null, refused: null }
    : { ticket, notStarted, refused }
}
