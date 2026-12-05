// An ask a paired server's agent sent an agent here is admitted as the owner's own mail, through
// the peer-mail bot path, once allowed or approved; the waiting row goes in the admission's write.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { ClientAskPayload } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { deliverPeerMailToBot } from '../../../rpc/methods/orchestration/federation/peer-mail-bot-delivery'
import { peerMailSenderSnapshot } from '../peer-mail/peer-mail-sender-snapshot'
import {
  dropPairedServerAsk,
  getPairedServerAccess,
  getPairedServerAsk,
  listPairedServerAsks,
  type PairedServerAskRow
} from '../../db/federation/paired-server-asks-store'
import {
  declineHeldPairedServerAsk,
  safeJson,
  type PairedServerDeclineReason
} from './paired-server-ask-decline'
import { publishPairedAskEffects } from './paired-server-ask-effects'
import { toSafeDisplayLine } from '../../../../../shared/text/display-text-safety'
import { pairedServerLabel } from './paired-server-display-name'

// Admissions running now, by message id, so two answers or two passes never admit one ask twice.
const admitting = new Set<string>()

/** Whether a pass is delivering this ask now; turning a server off leaves it to that pass. */
export function isPairedServerAskAdmitting(messageId: string): boolean {
  return admitting.has(messageId)
}

async function admit(runtime: OrcaRuntimeService, row: PairedServerAskRow): Promise<void> {
  const db = runtime.getOrchestrationDb()
  // Each decline is its own write; its notice goes once that write has committed.
  const decline = (reason?: PairedServerDeclineReason) =>
    publishPairedAskEffects(runtime, db, declineHeldPairedServerAsk(runtime, row, reason))
  const parsed = ClientAskPayload.safeParse(safeJson(row.payload))
  // The pairing the ask came under, kept here: admitting needs no connection, and the answer goes
  // back when the server is reached again.
  const pairing = db.getPeerMailConversation(row.conversation_id)?.peer_fingerprint
  if (!parsed.success || !pairing) {
    decline()
    return
  }
  const { rootSession: _root, ...ask } = parsed.data
  // Its agent is gone: an address by its id would fall back to a name match on another agent.
  if (!runtime.bots.list().some((bot) => bot.id === row.bot_id)) {
    decline()
    return
  }
  // Named as this computer's own catalog names it, never as the server says.
  const serverName = await runtime
    .resolveOrchestrationWorkerServer(row.environment_id)
    .then((server) => toSafeDisplayLine(pairedServerLabel(server).name))
    .catch(() => '')
  // Settled while the name was read (declined, or delivered by another pass): nothing to deliver.
  if (getPairedServerAsk(db, row.message_id)?.state !== 'admit') {
    return
  }
  // Turned off since it was admitted: checked after the last await, so nothing lands after a revoke.
  if (getPairedServerAccess(db, row.server_key)?.state === 'dismissed') {
    decline({ kind: 'server_blocked', serverName: serverName || 'this server' })
    return
  }
  try {
    const routed = await deliverPeerMailToBot(
      runtime,
      // By the bot id its card showed, so a rename while it waited never sends it to another bot.
      {
        ...ask,
        to: `bot:${row.bot_id}`,
        conversationId: row.conversation_id,
        messageId: row.message_id
      },
      pairing,
      peerMailSenderSnapshot(ask.senderLabel, ask.sender),
      // Asks a server sends this computer are admitted as its own bot mail is, whoever's they are.
      null,
      {
        environmentId: row.environment_id,
        serverName,
        alsoOnAdmitted: () => void dropPairedServerAsk(db, row.message_id)
      }
    )
    if (routed !== 'delivered') {
      // Only an agent's bot takes these; anything else is declined.
      decline()
    }
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'delivery_in_progress') {
      return
    }
    if (error instanceof OrchestrationError) {
      // Refused here (a paused or removed bot, or an item number this computer can't resolve): its
      // asker hears it was declined.
      decline()
      return
    }
    // Anything else leaves it waiting in 'admit' for the next pass.
    console.warn(`[orchestration] Admitting ask ${row.message_id} failed:`, error)
  }
}

/** Admits every ask of this server (or every server) that is allowed or approved; one pass at a
 *  time per ask. */
export async function admitPairedServerAsks(
  runtime: OrcaRuntimeService,
  environmentId?: string
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  for (const row of listPairedServerAsks(db, { state: 'admit', environmentId })) {
    if (admitting.has(row.message_id)) {
      continue
    }
    admitting.add(row.message_id)
    try {
      await admit(runtime, row)
    } finally {
      admitting.delete(row.message_id)
    }
  }
}
