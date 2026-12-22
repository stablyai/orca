import { randomUUID } from 'node:crypto'
import { nativeChatUsageLimitContinueMessage } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  structuredAgentSessionMessageSendMutation,
  type StructuredAgentSessionTargetSelection
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { connectorClaimFor } from './structured-agent-session-connector-claims'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag,
  usageLimitReplyTurns,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'

/** An automatic continue of a usage-limit cut; it claims the connector requests the cut owes. */
export async function usageLimitContinueMutation(input: {
  sessionId: string
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt' | 'signedOut' | 'replyTurnItemId'> &
    SwitchReset
  at: number
  expectedRuntimeFence: number
  stopsCommands?: boolean
  /** The agent the chat moves to with this continue, when a limit moves it rather than waits. */
  targetSelection?: StructuredAgentSessionTargetSelection
  /** The cut is a turn its agent failed, not a usage limit: admitted only while it is the latest. */
  failedTurn?: boolean
}) {
  const { sessionId, cut } = input
  const claim = await connectorClaimFor(sessionId, {
    kind: 'usage_limit',
    ...usageLimitReplyTurns(cut)
  })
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
    ...(input.failedTurn
      ? { failedTurnContinuationOfTurnItemId: cut.turnItemId }
      : { usageLimitContinuationOfTurnItemId: cut.turnItemId }),
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {}),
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
