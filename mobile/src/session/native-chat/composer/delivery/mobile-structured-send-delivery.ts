import type { AgentSessionSendResult } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { SHARED_BOT_HOST_ERRORS } from '../../../../../../src/shared/bots/shared-with-me/shared-bot-hosts'
import { agentSessionRefusalOperationState } from '../../../../../../src/shared/agent-session/failures/agent-session-refusal-retry'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import type { StructuredAgentSessionMutationCallResult } from '../../agent-session/mobile-structured-agent-session-rpc'
import { STRUCTURED_AGENT_SESSION_SUBMISSION_MISSING } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-evidence'
import { translate } from '../../../../i18n/mobile-i18n'

export type MobileStructuredSendDelivery = {
  outcome: MobileNativeChatSendOutcome
  error: string | null
}

/** A withdrawn reply stops. It must not return to the queue or count as delivered. */
export function mobileStructuredReplyLiveFinish(
  outcome: MobileNativeChatSendOutcome
): 'withdrawn' | 'rejected' | 'continue' {
  if (outcome === 'withdrawn') {
    return 'withdrawn'
  }
  return outcome === 'rejected' ? 'rejected' : 'continue'
}

export function mobileStructuredSendDelivery(
  result: StructuredAgentSessionMutationCallResult<AgentSessionSendResult>,
  reply = false
): MobileStructuredSendDelivery {
  if (result.status === 'unknown') {
    return { outcome: 'unknown', error: null }
  }
  // Held for its host: drawn in the chat with its word until the host records it.
  if (result.status === 'failed' && result.sharedHostCode === SHARED_BOT_HOST_ERRORS.held) {
    return { outcome: 'accepted', error: null }
  }
  if (result.status === 'refused') {
    return agentSessionRefusalOperationState(result.code) === 'unknown'
      ? { outcome: 'unknown', error: null }
      : { outcome: 'rejected', error: result.message }
  }
  if (result.status !== 'accepted') {
    return { outcome: 'rejected', error: result.message }
  }
  if ('queued' in result.value && result.value.queued) {
    if (result.value.queued.state !== 'withdrawn') {
      return { outcome: 'queued', error: null }
    }
    return reply
      ? { outcome: 'withdrawn', error: null }
      : {
          outcome: 'rejected',
          error: translate('session.structuredSendDelivery.messageNotSent', 'Message not sent')
        }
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
  if (reply && submission.dispatchState === 'unknown') {
    return { outcome: 'unknown', error: null }
  }
  if (reply && submission.dispatchState === 'rejected') {
    return {
      outcome: 'rejected',
      error: translate('session.structuredSendDelivery.messageNotSent', 'Message not sent')
    }
  }
  return { outcome: 'accepted', error: null }
}
