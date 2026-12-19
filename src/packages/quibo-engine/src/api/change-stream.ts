import { isDeepStrictEqual } from 'node:util'
import type { WebSocket } from 'ws'
import type { Actor, EngineContext, TicketEvent } from '../contracts'
import { CLOSE_UNAUTHORIZED, type StreamMessage } from './protocol'

const BATCH = 500
const RECHECK_MS = 5_000

export async function lastSequence(context: EngineContext): Promise<number> {
  const [row] = await context.db.query<{ last_sequence: number }>(
    'SELECT last_sequence FROM event_counter'
  )
  return row?.last_sequence ?? 0
}

async function visibleTo(
  context: EngineContext,
  actor: Actor,
  events: TicketEvent[]
): Promise<TicketEvent[]> {
  if (actor.role !== 'cloud-runner') {
    return events
  }
  const claims = await context.claims.list(actor, actor.machineId ?? '')
  const own = new Set(claims.map((claim) => claim.ticketId))
  return events.filter((event) => event.ticketId !== null && own.has(event.ticketId))
}

function send(socket: WebSocket, message: StreamMessage): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.send(JSON.stringify(message), (error) => (error ? reject(error) : resolve()))
  })
}

/**
 * Live events only wake the pump; it always reads forward from the last sequence sent, so
 * nothing is missed or repeated between the backlog and the live feed.
 */
export function streamChanges(
  context: EngineContext,
  socket: WebSocket,
  token: string,
  actor: Actor,
  since: number
): void {
  let cursor = since
  let running = false
  let again = false
  let alive = true

  const stillAllowed = async (): Promise<boolean> => {
    if (isDeepStrictEqual(await context.authenticator.authenticate(token), actor)) {
      return true
    }
    socket.close(CLOSE_UNAUTHORIZED, 'Token no longer valid')
    return false
  }

  const pump = async (): Promise<void> => {
    again = true
    if (running) {
      return
    }
    running = true
    try {
      while (again && socket.readyState === socket.OPEN) {
        again = false
        const events = await context.events.since(cursor, BATCH)
        if (events.length === 0 || !(await stillAllowed())) {
          continue
        }
        for (const event of await visibleTo(context, actor, events)) {
          await send(socket, { type: 'event', event })
        }
        cursor = events.at(-1)?.sequence ?? cursor
        again ||= events.length === BATCH
      }
    } catch (error) {
      console.error('Change stream failed', error)
      socket.close(1011)
    } finally {
      running = false
    }
  }

  const unsubscribe = context.events.subscribe(() => void pump())
  const recheck = setInterval(() => {
    if (!alive) {
      socket.terminate()
      return
    }
    alive = false
    socket.ping()
    // A database hiccup is not a revocation; the next tick asks again.
    stillAllowed().catch(() => {})
    void pump()
  }, RECHECK_MS)
  socket.on('pong', () => (alive = true))
  socket.on('error', () => socket.terminate())
  socket.on('close', () => {
    clearInterval(recheck)
    unsubscribe()
  })
  void send(socket, { type: 'ready', sequence: since })
    .then(pump)
    .catch(() => socket.terminate())
}
