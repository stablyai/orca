import { randomUUID } from 'node:crypto'
import { nativeChatUsageLimitContinueMessage } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { structuredAgentSessionMessageSendMutation } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { connectorClaimFor } from './structured-agent-session-connector-claims'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'

/** An automatic continue of a usage-limit cut; it claims the connector requests the cut owes. */
export async function usageLimitContinueMutation(input: {
  sessionId: string
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt' | 'signedOut'> & SwitchReset
  at: number
  expectedRuntimeFence: number
  stopsCommands?: boolean
}) {
  const { sessionId, cut } = input
  // The walk keeps its original turn, but the latest spent turn holds the reply.
  const turnId =
    cut.signedOut?.cause === 'quota' ? (cut.signedOut.turnItemId ?? cut.turnItemId) : cut.turnItemId
  const claim = await connectorClaimFor(sessionId, { turnId, kind: 'usage_limit' })
  return structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: usageLimitContinueMessageId(
      input.at,
      usageLimitContinueTag(cut),
      randomUUID().replaceAll('-', '').slice(0, 16)
    ),
    expectedRuntimeFence: input.expectedRuntimeFence,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'text', text: nativeChatUsageLimitContinueMessage(input.stopsCommands === true) }
      ],
      ...(claim ? { connectorClaim: claim } : {})
    },
    usageLimitContinuationOfTurnItemId: cut.turnItemId,
    ...(cut.resetFromSwitch && cut.resetsAt !== undefined
      ? {
          usageLimitContinuation: {
            turnItemId: cut.turnItemId,
            resetsAt: cut.resetsAt,
            resetFromSwitch: true
          }
        }
      : {})
  })
}
