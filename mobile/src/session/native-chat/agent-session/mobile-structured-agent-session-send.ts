import type { AgentSessionSendResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { AgentJournalCursor } from '../../../../../src/shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSkillRef } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionSendControlFields,
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment,
  type StructuredAgentSessionTargetSelection
} from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentId } from '../../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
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
  /** Sent only when the host advertises `agent-session.switch-provider.v2`. */
  optionsAgent?: StructuredAgentId
  /** Sent only when the host advertises `agent-session.switch-provider.v2`. */
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Sent only when the host advertises `agent-session.send-usage-limit-continuation.v1`. */
  usageLimitContinuationOfTurnItemId?: string
  deadline?: number
  clientMessageId: string
  onError: MobileNativeChatSendErrorReporter
  onStaleTarget?: () => void
  onAccepted?: (cursor: AgentJournalCursor | undefined) => void
  /** The chat's computer's shared update line, for a refusal only an update fixes. */
  hostUpdate?: string
}): Promise<MobileNativeChatSendOutcome> {
  const timeoutMs = timeoutForDeadline(input.deadline)
  if (timeoutMs === null) {
    input.onError(translate('session.structuredSendDelivery.messageNotSent', 'Message not sent'))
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
      ...agentSessionSendControlFields({
        delivery: input.delivery,
        options: input.options,
        selection: input.selection,
        optionsAgent: input.optionsAgent,
        targetSelection: input.targetSelection,
        usageLimitContinuationOfTurnItemId: input.usageLimitContinuationOfTurnItemId
      })
    },
    clientOperationId: input.clientMessageId,
    timeoutMs,
    ...(input.hostUpdate ? { hostUpdate: input.hostUpdate } : {})
  })
  if (result.status === 'refused' && result.code === 'agent_session_checkpoint_stale') {
    input.onStaleTarget?.()
  }
  const outcome = mobileStructuredSendDelivery(result)
  if (outcome.error !== null) {
    input.onError(outcome.error)
  }
  if (outcome.outcome === 'accepted' && result.status === 'accepted') {
    input.onAccepted?.(result.cursor)
  }
  return outcome.outcome
}
