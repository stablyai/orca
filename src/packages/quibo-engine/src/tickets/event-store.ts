import { randomUUID } from 'node:crypto'
import type { EngineContext, EventStore, TicketEvent } from '../contracts'
import { scrubDeep } from '../redaction'

const POLL_MS = 250
const BATCH = 500

export type EventRow = {
  id: string
  sequence: number
  ticket_id: string | null
  author: TicketEvent['author']
  type: string
  data: TicketEvent['data']
  created_at: Date
}

export function toEvent(row: EventRow): TicketEvent {
  return {
    id: row.id,
    sequence: row.sequence,
    ticketId: row.ticket_id,
    author: row.author,
    type: row.type,
    data: row.data,
    createdAt: row.created_at.toISOString()
  }
}

type Feed = { cursor?: number; ready: Promise<void>; timer?: NodeJS.Timeout }

export function createEventStore(context: EngineContext): EventStore {
  const listeners = new Set<(event: TicketEvent) => void>()
  let feed: Feed | null = null

  async function read(sequence: number, limit: number): Promise<TicketEvent[]> {
    const rows = await context.db.query<EventRow>(
      'SELECT * FROM events WHERE sequence > $1 ORDER BY sequence LIMIT $2',
      [sequence, limit]
    )
    return rows.map(toEvent)
  }

  async function markStart(target: Feed): Promise<void> {
    const [row] = await context.db.query<{ last_sequence: number }>(
      'SELECT last_sequence FROM event_counter'
    )
    target.cursor = row.last_sequence
  }

  // Polling sees only committed events, including ones written by other processes.
  function schedule(target: Feed, delay: number): void {
    if (feed !== target) {
      return
    }
    target.timer = setTimeout(async () => {
      let next = POLL_MS
      try {
        if (target.cursor === undefined) {
          await markStart(target)
        } else {
          const events = await read(target.cursor, BATCH)
          for (const event of events) {
            if (feed !== target) {
              return
            }
            target.cursor = event.sequence
            for (const listener of listeners) {
              try {
                listener(event)
              } catch (error) {
                console.error('Event listener failed', error)
              }
            }
          }
          next = events.length === BATCH ? 0 : POLL_MS
        }
      } catch {
        // The database may be briefly away; the cursor keeps our place.
      }
      schedule(target, next)
    }, delay)
    target.timer.unref()
  }

  return {
    async append(tx, event) {
      const [row] = await tx.query<EventRow>(
        `INSERT INTO events (id, ticket_id, author, type, data, created_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [
          randomUUID(),
          event.ticketId,
          JSON.stringify(event.author),
          event.type,
          JSON.stringify(scrubDeep(event.data, Infinity)),
          context.clock.now()
        ]
      )
      return toEvent(row)
    },
    async since(sequence, limit = BATCH) {
      // So "subscribe, then since" leaves no gap between the two.
      await feed?.ready
      return read(sequence, limit)
    },
    subscribe(listener) {
      listeners.add(listener)
      if (!feed) {
        const started: Feed = { ready: Promise.resolve() }
        feed = started
        started.ready = markStart(started)
          .catch(() => {})
          .then(() => schedule(started, POLL_MS))
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && feed) {
          clearTimeout(feed.timer)
          feed = null
        }
      }
    }
  }
}
