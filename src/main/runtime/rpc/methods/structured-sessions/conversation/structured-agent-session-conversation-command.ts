import type { z } from 'zod'
import type { ConversationCommandParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { recordMobileChatSend } from '../../../../../telemetry/mobile-client-telemetry'
import type { RpcContext } from '../../../core'
import {
  ensureStructuredHostInstalled,
  requireStructuredCapability,
  requireStructuredSessionHost,
  structuredCallerFor
} from '../creation/structured-agent-session-gate'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  captureTablessBackgroundRunPromotionEligibility,
  promoteTablessBackgroundRunTab
} from './background-run-tab-promotion'

/** A person's slash command runs as their send; the desktop composer counts it as one too. */
export async function runConversationCommandForClient(
  params: z.infer<typeof ConversationCommandParams>,
  ctx: RpcContext
): Promise<RpcResultByMethod['agentSession.conversationCommand']> {
  requireStructuredCapability(ctx)
  // Queued outside the room, its card could never run; the room's own post can.
  if (params.command === 'compact' && params.envelope.sessionId.startsWith('bot-group-')) {
    throw new Error('Send through the group conversation to preserve its audience and provenance.')
  }
  await ensureStructuredHostInstalled(ctx)
  const host = requireStructuredSessionHost(ctx, params.envelope.sessionId)
  await host.reads.revealSession(params.envelope.sessionId)
  const eligibleForTabPromotion = captureTablessBackgroundRunPromotionEligibility(
    ctx,
    host,
    params.envelope.sessionId
  )
  const result = await host.conversationCommand(structuredCallerFor(ctx), {
    ...params,
    userSend: true
  })
  recordMobileChatSend(ctx.clientKind, host.reads.sessionAgent(params.envelope.sessionId), result)
  if (result.ok) {
    const promoted = await promoteTablessBackgroundRunTab({
      context: ctx,
      host,
      sessionId: params.envelope.sessionId,
      clientOperationId: params.envelope.clientOperationId,
      replayed: result.replayed,
      eligibleBeforeMutation: eligibleForTabPromotion
    })
    if (!promoted.ok) {
      return promoted
    }
  }
  return result
}
