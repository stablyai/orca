import type { AgentSessionSendResult } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { SHARED_BOT_HOST_ERRORS } from '../../../../../../src/shared/bots/shared-with-me/shared-bot-hosts'
import { agentSessionRefusalOperationState } from '../../../../../../src/shared/agent-session/failures/agent-session-refusal-retry'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import type { StructuredAgentSessionMutationCallResult } from '../../agent-session/mobile-structured-agent-session-rpc'
import { STRUCTURED_AGENT_SESSION_SUBMISSION_MISSING } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-evidence'
import { translate } from '../../../../i18n/mobile-i18n'

type MobileStructuredSendDelivery = {
  outcome: MobileNativeChatSendOutcome
  error: string | null
  /** True when this message is settled as rejected and should not be resent on automatic retries. */
  settledRefusal?: true
}

export function mobileStructuredSendDelivery(
  result: StructuredAgentSessionMutationCallResult<AgentSessionSendResult>
): MobileStructuredSendDelivery {
  if (result.status === 'unknown') {
    return { outcome: 'unknown', error: null }
  }
  // Held for its host: drawn in the chat with its word until the host records it.
  if (result.status === 'failed' && result.sharedHostCode === SHARED_BOT_HOST_ERRORS.held) {
    return { outcome: 'accepted', error: null }
  }
  if (result.status === 'refused') {
    // The other copy of this message, sent from Home or this chat, got there first.
    const { failure } = result
    const taken =
      failure.kind === 'refused' &&
      failure.code === 'agent_session_operation_conflict' &&
      failure.details?.reason === 'operationIdReused'
    const state = agentSessionRefusalOperationState(result.code)
    return taken || state === 'unknown'
      ? { outcome: 'unknown', error: null }
      : {
          outcome: 'rejected',
          error: result.message,
          ...(state === 'settled-rejected' ? { settledRefusal: true as const } : {})
        }
  }
  if (result.status !== 'accepted') {
    const settled =
      result.failure.kind === 'refused' &&
      agentSessionRefusalOperationState(result.failure.code) === 'settled-rejected'
    return {
      outcome: 'rejected',
      error: result.message,
      ...(settled ? { settledRefusal: true as const } : {})
    }
  }
  if ('queued' in result.value && result.value.queued) {
    return result.value.queued.state === 'withdrawn'
      ? {
          outcome: 'rejected',
          error: translate('session.structuredSendDelivery.messageNotSent', 'Message not sent'),
          settledRefusal: true
        }
      : { outcome: 'queued', error: null }
  }
  const submission = 'submission' in result.value ? result.value.submission : undefined
  if (!submission || submission.reason === STRUCTURED_AGENT_SESSION_SUBMISSION_MISSING) {
    return { outcome: 'unknown', error: null }
  }
  if (submission.queuedMessageId === result.value.clientMessageId) {
    return { outcome: 'unknown', error: null }
  }
  // Recorded rejections stay in history rather than returning to the composer; requeued submissions belong to their cards.
  if (submission.dispatchState === 'rejected' && submission.keptAsQueuedMessageId !== undefined) {
    return { outcome: 'queued', error: null }
  }
  return { outcome: 'accepted', error: null }
}
