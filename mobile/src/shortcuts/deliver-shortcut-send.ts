import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionSendResult } from '../../../src/shared/agent-session/agent-session-wire'
import { AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS } from '../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalOperationState } from '../../../src/shared/agent-session/failures/agent-session-refusal-retry'
import type { AgentSessionWriteFailure } from '../../../src/shared/agent-session/failures/agent-session-write-failure'
import { createStructuredAgentSessionOperationId } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  agentSessionSendControlFields,
  structuredAgentSessionSendBody
} from '../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { SHARED_BOT_HOST_ERRORS } from '../../../src/shared/bots/shared-bot-hosts'
import { structuredAgentSessionBlocksTooLarge } from '../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { openBotHomeChat } from '../bots/host-bots-read'
import { translate } from '../i18n/mobile-i18n'
import { readHostStatusReply } from '../query/host-status-query'
import { mobileAgentSessionWriteNoticeText } from '../session/native-chat/agent-session/agent-session-write-notice-copy'
import { requestStructuredAgentSessionMutation } from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import { mobileStructuredSendDelivery } from '../session/native-chat/composer/delivery/mobile-structured-send-delivery'
import { readProbedHostCapabilities } from '../transport/connection/host-status-probe-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { noteShortcutSendTried, type ShortcutSend } from './pending-shortcut-sends'

const DELIVERY_TIMEOUT_MS = 20_000

export type ShortcutDelivery =
  | { kind: 'delivered' }
  /** Not taken, but a later try may be; `reason` is the computer's, when it gave one. */
  | { kind: 'waiting'; reason?: string }
  /** The computer, or the phone before it, will never take this message. */
  | { kind: 'refused'; reason: string }
  /** It may already be in the chat, and no later try can tell. */
  | { kind: 'maybe-sent' }

function neverTaken(failure: AgentSessionWriteFailure): boolean {
  return (
    failure.kind === 'refused' &&
    (failure.code === 'structured_agent_session_unsupported' ||
      agentSessionRefusalOperationState(failure.code) === 'settled-rejected')
  )
}

/** Sends the message to the bot's Home Chat from the app itself: the chat's page is the computer's
 *  web document, which can't see the phone's queue. */
export async function deliverShortcutSend(
  client: RpcClient,
  send: ShortcutSend
): Promise<ShortcutDelivery> {
  const body = structuredAgentSessionSendBody(send.text, [])
  if (structuredAgentSessionBlocksTooLarge(body.blocks)) {
    const reason = mobileAgentSessionWriteNoticeText(
      AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS,
      translate
    )
    return { kind: 'refused', reason }
  }
  const options = { timeoutMs: DELIVERY_TIMEOUT_MS, budgetSpansConnect: true }
  try {
    const opened = await openBotHomeChat(client, send.bot.botId, options)
    if ('refusal' in opened) {
      return { kind: 'waiting', reason: opened.refusal }
    }
    const { sessionId } = opened
    if (send.triedSessionId && send.triedSessionId !== sessionId) {
      return { kind: 'maybe-sent' }
    }
    const capabilities = readProbedHostCapabilities(await readHostStatusReply(client, options))
    // One id for every try, so a computer that has the message answers without taking it twice.
    const clientOperationId = createStructuredAgentSessionOperationId(() => send.id, send.createdAt)
    noteShortcutSendTried(send.id, sessionId)
    const result = await requestStructuredAgentSessionMutation<AgentSessionSendResult>({
      client,
      method: 'agentSession.send',
      fingerprintMethod: 'agentSession.send',
      sessionId,
      expectedRuntimeFence: null,
      fields: {
        body,
        ...agentSessionSendControlFields(
          capabilities?.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY)
            ? { delivery: 'queue-if-active' }
            : {}
        )
      },
      clientOperationId,
      timeoutMs: DELIVERY_TIMEOUT_MS
    })
    if (result.status === 'unknown') {
      return { kind: 'waiting' }
    }
    const { outcome, error } = mobileStructuredSendDelivery(result)
    if (outcome === 'accepted' || outcome === 'queued') {
      return { kind: 'delivered' }
    }
    if (result.status === 'accepted') {
      // Withdrawn in the chat, so someone has dealt with it; else the computer can't find it.
      return { kind: outcome === 'rejected' ? 'delivered' : 'maybe-sent' }
    }
    // A reused id was taken by an earlier try.
    if (
      outcome === 'unknown' ||
      (result.status === 'refused' && result.code === 'agent_session_operation_conflict')
    ) {
      return { kind: 'maybe-sent' }
    }
    const reason = error ?? result.message
    const unshared =
      result.status === 'failed' && result.sharedHostCode === SHARED_BOT_HOST_ERRORS.unshared
    if (unshared || neverTaken(result.failure)) {
      return { kind: 'refused', reason }
    }
    if (!send.triedSessionId) {
      noteShortcutSendTried(send.id, null)
    }
    // Only the computer's own refusal says more than "can't reach it".
    return result.failure.kind === 'refused' ? { kind: 'waiting', reason } : { kind: 'waiting' }
  } catch (error) {
    console.warn('[shortcuts] message not sent', error)
    return { kind: 'waiting' }
  }
}
