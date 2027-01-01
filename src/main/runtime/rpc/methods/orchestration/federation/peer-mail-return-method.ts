import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { MEMBER_OWN } from '../../../callers/rpc-method-callers'
import {
  PeerMailRelayPayload,
  PeerMailReturnParams
} from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import {
  clientEnvironmentParts,
  isClientEnvironment
} from '../../../../orchestration/federation/client-asks/client-ask-environment'
import { storePeerReply } from '../../../../orchestration/federation/peer-mail/peer-reply-store'
import { workspaceTeammateOf } from '../../../../../bots/team-share/agent-workspace-tracker'
import { teammateMailAsker } from './peer-mail-bot-delivery'
import { requireRuntimePairing } from './peer-mail-methods'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'

/** A paired computer hands back the replies and notices its agents owe asks from this Orca's agents,
 *  in the pull's item shape; it acknowledges on its side exactly what this answers as taken. */
export const ORCHESTRATION_PEER_MAIL_RETURN_METHOD = defineOrchestrationMethod({
  name: 'orchestration.peerMailReturn',
  access: { kind: 'localOnly', targets: {} },
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: MEMBER_OWN },
  params: PeerMailReturnParams,
  handler: (params, ctx) => {
    const peerFingerprint = requireRuntimePairing(ctx)
    const { runtime } = ctx
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const through = new Map<string, number>()
    const gone = new Set<string>()
    let returned = false
    for (const item of params.items) {
      const conversation = db.peerMail.getPeerMailConversation(item.conversationId)
      // Only this Orca's conversation with that computer, under the pairing it calls with now.
      if (
        conversation?.role !== 'home' ||
        !isClientEnvironment(conversation.environment_id) ||
        conversation.peer_fingerprint !== peerFingerprint
      ) {
        gone.add(item.conversationId)
        continue
      }
      const payload = PeerMailRelayPayload.safeParse(parseJsonOrNull(item.payload))
      if (payload.success) {
        const teammate = workspaceTeammateOf(ctx)
        const stored = storePeerReply(runtime, db, conversation, item.messageId, payload.data, {
          verifiedHostId:
            !teammate && conversation.environment_id
              ? clientEnvironmentParts(conversation.environment_id)?.installationId
              : undefined,
          ...(teammate ? { teammate: teammateMailAsker(runtime, teammate) } : {})
        })
        if (stored) {
          returned = true
          runtime.parts.mail.notifyMessageArrived(stored.to_handle, stored.type)
        }
      } else {
        console.warn(
          `[orchestration] Dropped an unreadable reply ${item.messageId} from a paired computer`
        )
      }
      through.set(
        item.conversationId,
        Math.max(through.get(item.conversationId) ?? 0, item.sequence)
      )
    }
    if (returned) {
      runtime.parts.mail.notifyPeerMailReturned()
    }
    return {
      acknowledgments: [...through].map(([conversationId, throughSequence]) => ({
        conversationId,
        throughSequence
      })),
      gone: [...gone]
    }
  }
})
