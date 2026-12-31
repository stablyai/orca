// Replies and notices this computer's agents owe asks from a paired server's agents wait in its
// relay queue; it hands them back as soon as one is queued, since the server can't pull from here.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { FederationRelayItemRow } from '../../db/orchestration-records'
import type { PairedServerAsks } from './paired-server-asks-pull'

const RETURN_TIMEOUT_MS = 15_000
const PAGE = 50

const Returned = lazyZodSchema(() =>
  z.object({
    acknowledgments: z.array(
      z.object({ conversationId: z.string(), throughSequence: z.number().int().nonnegative() })
    ),
    gone: z.array(z.string())
  })
)

// Per server: a flush is running, and whether a wake landed while it ran.
type Flush = { again: boolean; done: Promise<void> }
const flushingByRuntime = new WeakMap<object, Map<string, Flush>>()

// Ordered by the relay row, so it walks the unacknowledged index and stops at the page.
const OWED_PAGE_SQL = `SELECT i.dispatch_id, i.sequence, i.message_id, i.kind, i.payload
  FROM federation_relay_items i JOIN peer_mail_conversations c ON c.conversation_id = i.dispatch_id
  WHERE c.role = 'peer' AND c.environment_id = ? AND i.direction = 'to_home' AND i.acked_at IS NULL
  ORDER BY i.dispatch_id, i.sequence LIMIT ${PAGE}`

type OwedItem = Pick<
  FederationRelayItemRow,
  'dispatch_id' | 'sequence' | 'message_id' | 'kind' | 'payload'
>

/** One page to the server; true when more may be waiting. A page the server took nothing of would
 *  only be sent again, so it waits for the next wake or pull. */
async function returnPage(runtime: OrcaRuntimeService, asks: PairedServerAsks): Promise<boolean> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches OwedItem.
  const items = db.db.prepare(OWED_PAGE_SQL).all(asks.environmentId) as OwedItem[]
  if (items.length === 0) {
    return false
  }
  // Items come in sequence order, so each conversation's first is its lowest.
  const sent = new Map<string, { first: number; last: number }>()
  for (const { dispatch_id, sequence } of items) {
    sent.set(dispatch_id, { first: sent.get(dispatch_id)?.first ?? sequence, last: sequence })
  }
  const returned = Returned.parse(
    await runtime.parts.orchestration.callOrchestrationWorkerServer(
      asks.environmentId,
      'orchestration.peerMailReturn',
      {
        items: items.map((item) => ({
          conversationId: item.dispatch_id,
          sequence: item.sequence,
          messageId: item.message_id,
          kind: item.kind,
          payload: item.payload
        }))
      },
      RETURN_TIMEOUT_MS
    )
  )
  let tookAny = false
  for (const { conversationId, throughSequence } of [
    ...returned.acknowledgments,
    // A conversation the server no longer has under this pairing: its askers were told there.
    ...returned.gone.map((id) => ({ conversationId: id, throughSequence: Infinity }))
  ]) {
    const range = sent.get(conversationId)
    if (!range || throughSequence < range.first) {
      continue
    }
    tookAny = true
    db.relayAcks.acknowledgeFederationRelay({
      dispatchId: conversationId,
      direction: 'to_home',
      throughSequence: Math.min(throughSequence, range.last)
    })
  }
  return tookAny && items.length === PAGE
}

/** Hands back what is owed now; a failure leaves it queued for the next wake or pull. A call while
 *  one runs makes it page again, and resolves when it ends. */
export function flushPairedServerReturns(
  runtime: OrcaRuntimeService,
  asks: PairedServerAsks
): Promise<void> {
  const flushing = flushingByRuntime.get(runtime) ?? new Map<string, Flush>()
  flushingByRuntime.set(runtime, flushing)
  const running = flushing.get(asks.environmentId)
  if (running) {
    running.again = true
    return running.done
  }
  const state: Flush = { again: true, done: Promise.resolve() }
  flushing.set(asks.environmentId, state)
  state.done = (async () => {
    try {
      while (state.again) {
        state.again = false
        if (await returnPage(runtime, asks)) {
          state.again = true
        }
      }
    } catch (error) {
      console.warn(`[orchestration] Returning replies to ${asks.serverName} failed:`, error)
    } finally {
      flushing.delete(asks.environmentId)
    }
  })()
  return state.done
}
