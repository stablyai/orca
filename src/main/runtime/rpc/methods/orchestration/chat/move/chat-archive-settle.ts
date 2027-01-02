import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { ChatArchiveSettleParams } from '#shared/rpc-contract/orchestration/orchestration-chat-move-params'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import { settleChatMovedAway } from './chat-moved-away'
import { publishChatTabInBackground } from '../../../../../session-tabs/chat/background-chat-tab-publication'
import {
  peerOwnerOf,
  requireOwnSealedChatMove,
  requirePeerMayMoveChat
} from './chat-move-peer-access'

export type ChatSettleReceipt = { settled: boolean }

export const ORCHESTRATION_CHAT_SETTLE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chatArchiveSettle',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatArchiveSettleParams,
    handler: async (params, ctx) => {
      const owner = requirePeerMayMoveChat(peerOwnerOf(ctx))
      await requireOwnSealedChatMove(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        owner,
        params
      )
      return settleChatMoveHere(ctx.runtime, params.dispatchId, params.moved)
    }
  })
]

/**
 * The source's end of a move: a chat that opened on its target counts as moved away from here; a
 * chat whose move failed gets its tab back on every client, closed, with its conversation intact.
 */
export async function settleChatMoveHere(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  moved: boolean
): Promise<ChatSettleReceipt> {
  const sessionId = await settleChatMovedAway(dispatchId, moved)
  if (sessionId && !moved) {
    await reopenChatTab(runtime, sessionId).catch((error: unknown) => {
      console.warn('[chat-move] the chat stayed here, but its tab did not reopen', error)
    })
  }
  return { settled: sessionId !== null }
}

async function reopenChatTab(runtime: OrcaRuntimeService, sessionId: string): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (host) {
    await publishChatTabInBackground(runtime.parts.chats, host, sessionId)
  }
}
