import type { AgentSessionSendResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { AgentJournalCursor } from '../../../../../src/shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSkillRef } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment,
  type StructuredAgentSessionTargetSelection
} from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS } from '../../../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import { mobileAgentSessionWriteNoticeText } from './agent-session-write-notice-copy'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileNativeChatSendOutcome } from '../composer/delivery/mobile-native-chat-send'
import {
  requestStructuredAgentSessionMutation,
  timeoutForDeadline
} from './mobile-structured-agent-session-rpc'
import { mobileStructuredSendDelivery } from '../composer/delivery/mobile-structured-send-delivery'
import type { MobileNativeChatSendErrorReporter } from '../composer/delivery/use-mobile-native-chat-send-error'
import { translate } from '../../../i18n/mobile-i18n'
import { retireMobileStructuredAgentSwitchPick } from './mobile-structured-agent-switch-picks'

export async function sendMobileStructuredAgentSessionMessage(input: {
  client: RpcClient
  sessionId: string
  /** Null only for a host that takes no fence (`sendsWithoutFence`). */
  expectedRuntimeFence: number | null
  text: string
  attachments: readonly StructuredAgentSessionAttachment[]
  /** Sent only when the host advertises `agent-session.send-skills.v1`. */
  skills?: readonly AgentJournalSkillRef[]
  /** Sent only when the host advertises `agent-session.queued-messages.v2`. */
  delivery?: 'queue-if-active'
  /** Sent only when the host advertises `agent-session.send-selection.v1`. */
  selection?: Readonly<Record<string, string>>
  /** Sent only when the host advertises `agent-session.send-options.v1`. */
  options?: Readonly<Record<string, string>>
  /** Sent only when the host advertises `agent-session.switch-provider.v1`. */
  optionsAgent?: string
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Sent only when the host advertises `agent-session.send-usage-limit-continuation.v1`. */
  usageLimitContinuationOfTurnItemId?: string
  deadline?: number
  clientMessageId: string
  onError: MobileNativeChatSendErrorReporter
  onAccepted?: (cursor: AgentJournalCursor | undefined) => void
  /** The chat's computer's shared update line, for a refusal only an update fixes. */
  hostUpdate?: string
}): Promise<MobileNativeChatSendOutcome> {
  const timeoutMs = timeoutForDeadline(input.deadline)
  if (timeoutMs === null) {
    input.onError('Message not sent')
    return 'rejected'
  }
  const body = structuredAgentSessionSendBody(input.text, input.attachments, input.skills)
  // The host refuses it unexplained, so say why here and keep the draft.
  if (structuredAgentSessionBlocksTooLarge(body.blocks)) {
    input.onError(
      mobileAgentSessionWriteNoticeText(AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS, translate)
    )
    return 'rejected'
  }
  // Use one operation id per Send action so separate taps cannot replay each other.
  const result = await requestStructuredAgentSessionMutation<AgentSessionSendResult>({
    client: input.client,
    method: 'agentSession.send',
    fingerprintMethod: 'agentSession.send',
    sessionId: input.sessionId,
    expectedRuntimeFence: input.expectedRuntimeFence,
    fields: {
      body,
      ...(input.delivery ? { delivery: input.delivery } : {}),
      ...(input.options ? { options: input.options } : {}),
      ...(input.selection !== undefined ? { selection: input.selection } : {}),
      ...(input.optionsAgent ? { optionsAgent: input.optionsAgent } : {}),
      ...(input.targetSelection ? { targetSelection: input.targetSelection } : {}),
      ...(input.usageLimitContinuationOfTurnItemId
        ? { usageLimitContinuationOfTurnItemId: input.usageLimitContinuationOfTurnItemId }
        : {})
    },
    clientOperationId: input.clientMessageId,
    timeoutMs,
    ...(input.hostUpdate ? { hostUpdate: input.hostUpdate } : {})
  })
  const outcome = mobileStructuredSendDelivery(result)
  if (outcome.error !== null) {
    input.onError(outcome.error)
  }
  if (outcome.outcome === 'accepted' && result.status === 'accepted') {
    input.onAccepted?.(result.cursor)
  }
  // Spent once it reached the host: a queued card carries its own target, and a refused pick would
  // refuse every later message. Only a send that never arrived keeps it for the resend.
  if (input.targetSelection && (outcome.outcome !== 'rejected' || result.status === 'refused')) {
    retireMobileStructuredAgentSwitchPick(input.sessionId, input.targetSelection.agent)
  }
  return outcome.outcome
}
