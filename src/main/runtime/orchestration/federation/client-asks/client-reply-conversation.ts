import type { OrcaRuntimeService } from '../../../orca-runtime'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { latestClientPairing } from '../../db/federation/replaced-client-pairings-store'
import type { PeerMailConversationRow } from '../../db/federation/peer-mail-store'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { CLIENT_ENVIRONMENT_PREFIX, clientEnvironmentParts } from './client-ask-environment'
import { clientListeningOnDevice, lastClientAskName } from './client-ask-listeners'

type ClientParts = { deviceId: string; installationId: string }

/** The conversation a reply to a paired computer's agent is queued on: the one its mail came on while
 *  that pairing lasts, connected or not. A re-paired computer drops a reply on a conversation it
 *  doesn't keep, so there it is one an ask already opened under the new pairing, else refused. */
export function clientReplyConversation(
  runtime: OrcaRuntimeService,
  conversation: PeerMailConversationRow,
  client: ClientParts
): PeerMailConversationRow {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const pairing =
    clientListeningOnDevice(runtime, client.deviceId, client.installationId)?.fingerprint ??
    latestClientPairing(db, client.installationId, conversation.peer_fingerprint)
  const current =
    pairing === conversation.peer_fingerprint
      ? conversation
      : askedConversation(db, {
          localParty: conversation.local_party ?? '',
          installationId: client.installationId,
          pairing
        })
  const name =
    toSafeDisplayLine(lastClientAskName(runtime, client.installationId) ?? '') || 'That computer'
  if (!current) {
    throw refusal(
      `${name} was paired with this Orca again and no longer has this conversation.`,
      'Start'
    )
  }
  const { deviceId } = clientEnvironmentParts(current.environment_id ?? '') ?? client
  if (runtime.parts.host.botShareDevices?.isPairingGone(deviceId)) {
    throw refusal(`${name} is no longer paired with this Orca.`, 'Once it is paired again, start')
  }
  return current
}

function refusal(reason: string, start: string): OrchestrationError {
  return new OrchestrationError(
    'request_mismatch',
    `${reason} No reply was sent. ${start} a new message with \`orca orchestration send --on-client <computer> --to bot:<id>\`; \`orca bot list\` shows both while it is connected.`,
    { effectsApplied: false }
  )
}

/** This agent's conversation with the computer under `pairing`, once an ask or its answer was on it. */
function askedConversation(
  db: OrchestrationDb,
  params: { localParty: string; installationId: string; pairing: string }
): PeerMailConversationRow | undefined {
  return db.db
    .prepare(
      `SELECT c.conversation_id FROM peer_mail_conversations c
       WHERE c.role = 'home' AND c.peer_fingerprint = ? AND c.local_party = ?
         AND c.environment_id LIKE '${CLIENT_ENVIRONMENT_PREFIX}%'
         AND (EXISTS (
             SELECT 1 FROM federation_relay_items i
             WHERE i.dispatch_id = c.conversation_id AND i.direction = 'to_worker'
               AND i.kind = 'client_ask')
           -- A task reset deletes the relayed ask and keeps this.
           OR EXISTS (
             SELECT 1 FROM peer_questions_out q WHERE q.conversation_id = c.conversation_id)
           OR EXISTS (
             SELECT 1 FROM peer_mail_messages p WHERE p.conversation_id = c.conversation_id))
       ORDER BY c.rowid DESC`
    )
    .all(params.pairing, params.localParty)
    .map((row) => db.peerMail.getPeerMailConversation(String(row.conversation_id)))
    .find(
      (row) =>
        clientEnvironmentParts(row?.environment_id ?? '')?.installationId === params.installationId
    )
}
