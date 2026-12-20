// Structural subset of the engine client, which this package's rootDir cannot import.
type EngineTicket = {
  id: string
  number: number
  title: string
  body: string
  status: string
  reason?: string | null
  workflowName: string | null
  updatedAt: string
}

type EngineTicketEvent = {
  sequence: number
  type: string
  author: { kind: string }
  data: Record<string, unknown>
  createdAt: string
}

export type EngineTicketSource = {
  tickets: {
    list: () => Promise<EngineTicket[]>
    history: (ticketId: string) => Promise<EngineTicketEvent[]>
  }
}

const PHASES: Record<string, string> = {
  open: 'queued',
  waiting: 'queued',
  'needs-approval': 'spec',
  'needs-owner': 'in-progress',
  running: 'in-progress',
  stopping: 'in-progress',
  done: 'done',
  cancelled: 'done'
}

const NEEDS_HUMAN = new Set(['needs-approval', 'needs-owner'])

export const engineCardId = (ticket: { number: number }): string => `T-${ticket.number}`

/** Panels name tickets by card id; engine calls need the engine's own id. */
export async function findEngineTicketId(
  source: EngineTicketSource,
  cardId: string
): Promise<string | null> {
  const tickets = await source.tickets.list()
  return tickets.find((ticket) => engineCardId(ticket) === cardId)?.id ?? null
}

/** Engine tickets in the row shape the factory panels already read. */
export function createEngineReader(source: EngineTicketSource) {
  return {
    connection: undefined,
    async tickets(limit: number) {
      const tickets = await source.tickets.list()
      return [...tickets]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit)
        .map((ticket) => ({
          id: engineCardId(ticket),
          phase: PHASES[ticket.status] ?? ticket.status,
          title: ticket.title,
          flow: ticket.workflowName,
          body: {
            spec: ticket.body,
            reason: ticket.reason ?? '',
            humanGates: NEEDS_HUMAN.has(ticket.status) ? [ticket.status] : []
          },
          updated_at: ticket.updatedAt
        }))
    },
    async events({ ticketId, limit }: { ticketId: string; limit: number }) {
      const id = await findEngineTicketId(source, ticketId)
      const events = id ? await source.tickets.history(id) : []
      return events.slice(-limit).map((event) => ({
        id: event.sequence,
        ts: event.createdAt,
        ticket_id: ticketId,
        kind: event.type,
        cmd: '',
        by: event.author.kind,
        body: event.data,
        inserted_at: event.createdAt
      }))
    },
    async close() {}
  }
}
