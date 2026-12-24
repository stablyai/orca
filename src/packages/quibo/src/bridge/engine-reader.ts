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
  /** Newer engines say which step it is at. */
  place?: TicketPlace | null
  facts?: { prState: string | null } | null
  /** Set while another tool has it; `external` then says how far it is. */
  heldBy?: string | null
  external?: { phase: string } | null
}

type TicketPlace = {
  index: number
  steps: { name: string; kind?: string; verdict?: boolean }[]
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

// 'unknown' has no column, so nobody reads a guess.
const EXTERNAL_PHASES: Record<string, string> = {
  implementation: 'in-progress',
  verification: 'review',
  merge: 'review',
  deploy: 'review'
}

const AT_ITS_STEP = new Set(['needs-approval', 'needs-owner', 'running', 'stopping'])
const SPEC_STEP = /^(spec|plan|planning|design)$/i

function stepPhase({ index, steps }: TicketPlace): string | null {
  const step = steps[index]
  if (!step) {
    return null
  }
  const isWork = ({ name, kind, verdict }: TicketPlace['steps'][number]) =>
    kind === 'agent' && !verdict && !SPEC_STEP.test(name)
  const reached = steps.slice(0, index + 1)
  if (!reached.some(isWork) && reached.some(({ name }) => SPEC_STEP.test(name))) {
    return 'spec'
  }
  return isWork(step) ? 'in-progress' : 'review'
}

/** The run is over, but its result is not in until someone merges or closes the pull request. */
export const waitsForPullRequest = ({
  status,
  facts
}: Pick<EngineTicket, 'status' | 'facts'>): boolean =>
  status === 'done' && (facts?.prState === 'open' || facts?.prState === 'draft')

/** The step decides, because a status such as needs-approval can come at any of them. */
function phaseOf({
  status,
  place,
  facts,
  heldBy,
  external
}: Pick<EngineTicket, 'status' | 'place' | 'facts' | 'heldBy' | 'external'>): string {
  if (heldBy && external && status === 'open') {
    return EXTERNAL_PHASES[external.phase] ?? external.phase
  }
  if (waitsForPullRequest({ status, facts })) {
    return 'review'
  }
  const parked = status === 'waiting' && place?.steps[place.index]?.kind === 'check'
  const fromStep = place && (parked || AT_ITS_STEP.has(status)) ? stepPhase(place) : null
  return fromStep ?? PHASES[status] ?? status
}

const NEEDS_HUMAN = new Set(['needs-approval', 'needs-owner'])

// The engine's OUTRUN_REASON; the ticket carries no other mark of a lost claim.
const OUTRUN = /claimed this ticket while one was offline/i

/** Two machines ran the ticket and the engine waits for a person to pick a result. */
export const isSyncConflict = (ticket: { status: string; reason?: string | null }): boolean =>
  ticket.status === 'needs-owner' && OUTRUN.test(ticket.reason ?? '')

export const engineCardId = (ticket: { number: number }): string => `T-${ticket.number}`

/** Panels name tickets by card id; engine calls need the engine's own id. */
export async function findEngineTicketId(
  source: EngineTicketSource,
  cardId: string
): Promise<string | null> {
  const tickets = await source.tickets.list()
  return tickets.find((ticket) => engineCardId(ticket) === cardId)?.id ?? null
}

/** One engine ticket in the row shape the factory panels already read. */
export function engineTicketRow(ticket: Omit<EngineTicket, 'id'>) {
  return {
    id: engineCardId(ticket),
    phase: phaseOf(ticket),
    title: ticket.title,
    flow: ticket.workflowName,
    body: {
      spec: ticket.body,
      reason: ticket.reason ?? '',
      humanGates: NEEDS_HUMAN.has(ticket.status) ? [ticket.status] : [],
      syncConflict: isSyncConflict(ticket)
    },
    updated_at: ticket.updatedAt
  }
}

export function createEngineReader(source: EngineTicketSource) {
  return {
    connection: undefined,
    async tickets(limit: number) {
      const tickets = await source.tickets.list()
      return [...tickets]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit)
        .map(engineTicketRow)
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
