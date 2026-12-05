// When a person removes a server pairing, or deletes an agent, what waits for them goes too, and
// each asker is told it was declined while that can still reach the server.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  forgetServerRoute,
  listPairedServerAsks,
  type PairedServerAskRow
} from '../../db/federation/paired-server-asks-store'
import { declineHeldPairedServerAsk } from './paired-server-ask-decline'
import { activePairedServerAsks, leavePairedServer } from './paired-server-asks-loop'
import { flushPairedServerReturns } from './paired-server-ask-returns'
import { pairedServerAsksFor } from './paired-server-asks-pull'
import { tellSender } from '../../../rpc/methods/orchestration/messaging/bot-request-sender-notice'
import { notifyPairedServerCardsChanged } from './paired-server-card-notices'
import {
  noPairedAskEffects,
  publishPairedAskEffectsAfter,
  type PairedAskEffects
} from './paired-server-ask-effects'

/** A deleted agent's waiting and admitted asks are declined. A failure is
 *  logged, never thrown: the deletion goes ahead. */
export function forgetPairedServerAsksOf(runtime: OrcaRuntimeService, botId: string): void {
  try {
    forgetAsksOf(runtime, botId)
  } catch (error) {
    console.warn(`[orchestration] Declining asks for deleted bot ${botId} failed:`, error)
  }
}

function forgetAsksOf(runtime: OrcaRuntimeService, botId: string): void {
  const db = runtime.getOrchestrationDb()
  // A server's prompt it showed moves to the agent the server's next waiting ask names.
  declineEach(
    runtime,
    (state) => listPairedServerAsks(db, { state }).filter((ask) => ask.bot_id === botId),
    'all'
  )
}

/** Declines each held row in its own write. What committed is announced once, after the loop, even
 *  when a later row throws: a rolled-back row adds nothing, and the error still propagates. On
 *  success the card notice is `onSuccess`; after a failure it names the committed rows' agents. */
function declineEach(
  runtime: OrcaRuntimeService,
  rowsIn: (state: 'card' | 'admit') => PairedServerAskRow[],
  onSuccess: PairedAskEffects['cards']
): void {
  const effects = noPairedAskEffects()
  const committedBots = new Set<string>()
  let failed = true
  try {
    for (const state of ['card', 'admit'] as const) {
      for (const row of rowsIn(state)) {
        if (declineHeldPairedServerAsk(runtime, row).noticeQueued) {
          effects.noticeQueued = true
          committedBots.add(row.bot_id)
        }
      }
    }
    failed = false
  } finally {
    effects.cards = failed ? committedBots : onSuccess
    publishPairedAskEffectsAfter(runtime, runtime.getOrchestrationDb(), effects, failed)
  }
}

/** Asks an agent here took and hasn't answered: each asker hears the pairing is gone, by the
 *  conversation it asked on; an unread one is taken, so it isn't worked on for nobody. */
function tellUnansweredAskers(runtime: OrcaRuntimeService, environmentId: string): void {
  const db = runtime.getOrchestrationDb()
  const unanswered = db.db
    .prepare(
      `SELECT r.message_id FROM bot_requests r
       JOIN peer_mail_messages p ON p.message_id = r.message_id
       JOIN peer_mail_conversations c ON c.conversation_id = p.conversation_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE c.role = 'peer' AND c.environment_id = ? AND o.message_id IS NULL`
    )
    .all(environmentId)
  for (const row of unanswered) {
    const message = db.getMessageById(String(row.message_id))
    if (message) {
      tellSender(runtime, db, message, 'dropped', 'unpaired', undefined, () =>
        db.markAsRead([message.id], { kind: 'dropped', why: 'unpaired' })
      )
    }
  }
}

/** Cards are declined and askers of admitted asks are told. The declines are announced before the
 *  askers are told; the route's retirement re-reads every agent's rows. */
function settleHeldAsks(runtime: OrcaRuntimeService, environmentId: string): void {
  const db = runtime.getOrchestrationDb()
  declineEach(runtime, (state) => listPairedServerAsks(db, { state, environmentId }), new Set())
  tellUnansweredAskers(runtime, environmentId)
}

/** Every way a paired server goes away ends here, once the pairing store no longer holds it: what
 *  waits on it is settled and its switch goes, so a switch write still on its way finds it unpaired. */
export function settleRemovedPairedServerAsks(
  runtime: OrcaRuntimeService,
  environmentId: string
): void {
  settleHeldAsks(runtime, environmentId)
  retirePairedServerRoute(runtime, environmentId)
}

/** A person's removal, while the pairing still holds its credential: the same settling, and what is
 *  owed goes back and the server hears this computer left. A server that can't be reached now tells
 *  its askers when this computer pairs again or is removed there. */
export async function settlePairedServerAsksOnRemoval(
  runtime: OrcaRuntimeService,
  environmentId: string
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  settleHeldAsks(runtime, environmentId)
  // With no loop running now, what is owed still goes back while the pairing can reach the server.
  const asks =
    activePairedServerAsks(runtime, environmentId) ??
    (await pairedServerAsksFor(runtime, db, environmentId).catch(() => null))
  if (asks) {
    await flushPairedServerReturns(runtime, asks)
    await leavePairedServer(runtime, asks)
  }
  retirePairedServerRoute(runtime, environmentId)
}

/** The removed pairing's rows go, never to another pairing. */
function retirePairedServerRoute(runtime: OrcaRuntimeService, environmentId: string): void {
  const db = runtime.getOrchestrationDb()
  forgetServerRoute(db, environmentId)
  notifyPairedServerCardsChanged(runtime)
  // Replies to a server this computer no longer reaches can never go out.
  db.db
    .prepare(
      `UPDATE federation_relay_items SET acked_at = datetime('now')
       WHERE direction = 'to_home' AND acked_at IS NULL AND dispatch_id IN (
         SELECT conversation_id FROM peer_mail_conversations WHERE role = 'peer' AND environment_id = ?)`
    )
    .run(environmentId)
}
