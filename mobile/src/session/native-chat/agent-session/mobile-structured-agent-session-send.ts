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
import {
  parkMobileStructuredAgentSwitchPick,
  retireMobileStructuredAgentSwitchPick,
  spendMobileStructuredAgentSwitchPick
} from './mobile-structured-agent-switch-picks'
import type { AgentSessionWriteFailure } from '../../../../../src/shared/agent-session/failures/agent-session-write-failure'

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
  const target = input.targetSelection?.agent
  // Spent once the host takes it (a queued card carries its own target) or refuses the pick itself,
  // which would refuse every later message. Any other refusal hands the draft back with it, and an
  // unconfirmed send keeps it until the journal records the message.
  if (target && (outcome.outcome === 'accepted' || outcome.outcome === 'queued')) {
    spendMobileStructuredAgentSwitchPick(input.sessionId, target, input.clientMessageId)
  } else if (target && refusesPick(result)) {
    retireMobileStructuredAgentSwitchPick(input.sessionId, target)
  } else if (target && outcome.outcome === 'unknown') {
    parkMobileStructuredAgentSwitchPick(input.sessionId, target, input.clientMessageId)
  }
  return outcome.outcome
}

/** The host refused the send for its agent pick, not for anything the resend could fix. */
function refusesPick(result: { status: string; failure?: AgentSessionWriteFailure }): boolean {
  const failure = result.status === 'accepted' ? undefined : result.failure
  if (failure?.kind !== 'refused') {
    return false
  }
  return (
    (failure.code === 'agent_session_operation_invalid' &&
      failure.details?.reason === 'pickDropsApprovals') ||
    (failure.code === 'structured_agent_session_unsupported' &&
      failure.details?.reason === 'clientCapabilityMissing')
  )
}
