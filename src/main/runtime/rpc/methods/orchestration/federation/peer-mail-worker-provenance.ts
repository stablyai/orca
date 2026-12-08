import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { resolveOrchestrationParty } from '../../../../orchestration/addressing/orchestration-party'
import { currentDispatchAssigneeRun } from '../messaging/recipient-routing'
import { hashCanonical } from '../../../orchestration/mutations/orchestration-mutation-receipt'
import type { z } from 'zod'
import type { PeerMailDeliverParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'

type PeerMailRequest = z.infer<typeof PeerMailDeliverParams>

export function peerMailRequestHash(params: PeerMailRequest): string | undefined {
  try {
    const { senderLabel: _label, sender, ...content } = params
    const { computer: _computer, ...senderIdentity } = sender ?? {}
    return `v2:${hashCanonical({ ...content, ...(sender ? { sender: senderIdentity } : {}) })}`
  } catch {
    return undefined
  }
}

export function peerMailRequestMatches(params: PeerMailRequest, stored: string): boolean {
  try {
    return stored.startsWith('v2:')
      ? peerMailRequestHash(params) === stored
      : hashCanonical(params) === stored
  } catch {
    return false
  }
}

/** Save the mailbox's worker only when the sending pairing coordinates its Run. */
export function recordPeerMailWorkerRecipient(
  runtime: OrcaRuntimeService,
  messageId: string,
  addressed: string,
  peerFingerprint: string,
  request: PeerMailRequest
): string | undefined {
  try {
    const db = runtime.getOrchestrationDb()
    const mailbox = db.getMessageById(messageId)?.to_handle
    let dispatchId: string | undefined
    if (mailbox?.startsWith('dispatch:')) {
      dispatchId = mailbox.slice('dispatch:'.length)
    } else if (mailbox?.startsWith('run:')) {
      const party = resolveOrchestrationParty(addressed, db)
      const pane =
        party.paneKey ??
        (party.terminalHandle && runtime.getLiveTerminalPaneKey(party.terminalHandle))
      const owners = db.getActiveDispatchMailboxOwners(party.address, pane ?? undefined)
      const worker = owners.length === 1 ? owners[0] : undefined
      if (worker && currentDispatchAssigneeRun(runtime, db, worker)?.id === mailbox.slice(4)) {
        dispatchId = worker.id
      }
    }
    if (!dispatchId) {
      return undefined
    }
    const dispatch = db.getDispatchContextById(dispatchId)
    const peer = dispatch ? db.getPeerRun(dispatch.run_id) : undefined
    if (peer?.state !== 'open' || peer.peer_fingerprint !== peerFingerprint) {
      return undefined
    }
    const requestHash = peerMailRequestHash(request)
    if (!requestHash) {
      return undefined
    }
    db.db
      .prepare(`UPDATE peer_mail_messages SET recipient_dispatch_id = ?, recipient_payload_hash = ?
        WHERE message_id = ?`)
      .run(dispatchId, requestHash, messageId)
    return dispatchId
  } catch {
    return undefined
  }
}
