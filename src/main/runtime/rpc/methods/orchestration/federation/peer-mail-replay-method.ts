import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { PeerMailReplayParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { replayPeerRunQueue } from '../../../../orchestration/db/peer-runs/peer-run-queue-replay'
import { notifyPeerMailQueued } from '../../../../orchestration/federation/peer-mail/peer-mail-waiters'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { requireRuntimePairing } from './peer-mail-methods'

/** The paired Orca coordinating a peer Run here asks for items of its queue again (worker-reimport). */
export const ORCHESTRATION_PEER_MAIL_REPLAY_METHOD = defineOrchestrationMethod({
  name: 'orchestration.peerMailReplay',
  access: { kind: 'localOnly', targets: {} },
  permission: 'workspace',
  share: 'not-shared',
  params: PeerMailReplayParams,
  handler: (params, ctx) => {
    const peerFingerprint = requireRuntimePairing(ctx)
    const db = ctx.runtime.getOrchestrationDb()
    const replayed = replayPeerRunQueue(db, peerFingerprint, params)
    if (replayed === undefined) {
      throw new OrchestrationError(
        'invalid_argument',
        `Conversation ${params.conversationId} is no queue of a Run this Orca runs for the caller.`
      )
    }
    if (replayed > 0) {
      notifyPeerMailQueued(db.db)
    }
    return { replayed }
  }
})
