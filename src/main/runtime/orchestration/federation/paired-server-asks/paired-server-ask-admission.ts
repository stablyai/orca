// An ask a paired server's agent sent an agent here is admitted through the peer-mail bot path, once
// allowed or approved, as the owner's own mail, or as that of whoever shared the server's agent with
// them; the waiting row goes in the admission's write.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { ClientAskPayload } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { deliverPeerMailToBot } from '../../../rpc/methods/orchestration/federation/peer-mail-bot-delivery'
import { peerMailSenderSnapshot } from '../peer-mail/peer-mail-sender-snapshot'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { knownServerAsksSupport } from './paired-server-asks-pull'
import {
  dropPairedServerAsk,
  getPairedServerAsk,
  listPairedServerAsks,
  type PairedServerAskRow
} from '../../db/federation/paired-server-asks-store'
import { declineHeldPairedServerAsk, safeJson } from './paired-server-ask-import'
import { sharedHostKey } from '#shared/remote-runtime/pairing/shared-host-keys'
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import { toSafeDisplayLine } from '../../../../../shared/text/display-text-safety'
import { pairedServerLabel } from './paired-server-display-name'

// Admissions running now, by message id, so two answers or two passes never admit one ask twice.
const admitting = new Set<string>()

class AskNoLongerAdmitted extends Error {}

/** Whoever shared the agent of a shared host. Their account is not known here, so the share names them. */
function sharerOf(environmentId: string): BotRequestPerson {
  const name = toSafeDisplayLine(sharedHostKey(environmentId)?.ownerName ?? '')
  return {
    kind: 'person',
    source: 'orca',
    userId: environmentId,
    ...(name ? { name } : {}),
    workspaceId: null,
    role: 'member',
    relayed: true,
    asked: true
  }
}

async function admit(runtime: OrcaRuntimeService, row: PairedServerAskRow): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const parsed = ClientAskPayload.safeParse(safeJson(row.payload))
  // The pairing the ask came under, kept here: admitting needs no connection, and the answer goes
  // back when the server is reached again.
  const pairing = db.peerMail.getPeerMailConversation(row.conversation_id)?.peer_fingerprint
  if (!parsed.success || !pairing) {
    declineHeldPairedServerAsk(runtime, row)
    return
  }
  const { rootSession: _root, ...ask } = parsed.data
  const decline = () => declineHeldPairedServerAsk(runtime, row)
  // Its agent is gone: an address by its id would fall back to a name match on another agent.
  if (!runtime.parts.bots.records.list().some((bot) => bot.id === row.bot_id)) {
    decline()
    return
  }
  // Named as this computer's own catalog names it, never as the server says.
  const server = await runtime.parts.orchestration
    .resolveOrchestrationWorkerServer(row.environment_id)
    .catch(() => null)
  const serverName = server ? toSafeDisplayLine(pairedServerLabel(server).name) : ''
  const stripBotIdentity = !server || server.sharedHost === true
  const verifiedHostId = stripBotIdentity
    ? undefined
    : knownServerAsksSupport(runtime, server)?.serverInstallationId
  // Settled while the name was read (declined, reheld on switch off, or delivered): nothing to deliver.
  if (getPairedServerAsk(db, row.message_id)?.state !== 'admit') {
    return
  }
  let dropped = false
  try {
    const runtimeId = runtime.parts.host.getRuntimeId()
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
      peerMailSenderSnapshot(ask.senderLabel, ask.sender, {
        ownInstallationId: getPublishedHostDescriptor(runtimeId)?.installationId,
        verifiedHostId,
        teammate: stripBotIdentity
      }),
      null,
      {
        environmentId: row.environment_id,
        serverName,
        // A server no longer known may have been a shared host, so it isn't read as the owner's.
        ...(stripBotIdentity ? { sharedBy: sharerOf(row.environment_id) } : {}),
        alsoOnAdmitted: () => {
          if (dropped) {
            return
          }
          // Reheld on switch off, declined, or settled before commit: roll back this delivery atomically.
          if (!dropPairedServerAsk(db, row.message_id, 'admit')) {
            throw new AskNoLongerAdmitted()
          }
          dropped = true
        }
      }
    )
    if (routed !== 'delivered') {
      // Only an agent's bot takes these; anything else is declined.
      decline()
    } else {
      runtime.parts.bots.notifyBotsChanged({ kinds: ['chats'], botIds: [row.bot_id] })
    }
  } catch (error) {
    if (error instanceof AskNoLongerAdmitted) {
      return
    }
    if (error instanceof OrchestrationError && error.code === 'delivery_in_progress') {
      return
    }
    if (error instanceof OrchestrationError) {
      // Refused here (a paused or removed bot): its asker hears it was declined.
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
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
