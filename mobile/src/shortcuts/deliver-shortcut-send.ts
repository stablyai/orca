import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  agentSessionSendSubmission,
  type AgentSessionSendResult
} from '../../../src/shared/agent-session/agent-session-wire'
import { AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS } from '../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalOperationState } from '../../../src/shared/agent-session/failures/agent-session-refusal-retry'
import type { AgentSessionWriteFailure } from '../../../src/shared/agent-session/failures/agent-session-write-failure'
import { createStructuredAgentSessionOperationId } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { dispatchWasWithdrawn } from '../../../src/shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  agentSessionSendControlFields,
  structuredAgentSessionSendBody
} from '../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { SHARED_BOT_HOST_ERRORS } from '../../../src/shared/bots/shared-bot-hosts'
import { structuredAgentSessionBlocksTooLarge } from '../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { loadStoredHostProfiles } from '../host-catalog/host-metadata-store'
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
  | { kind: 'unpaired' }
  /** Not taken, and trying again under the same id wouldn't help. */
  | { kind: 'refused'; reason: string }
  /** The computer had it, and it was taken back before the bot got it. */
  | { kind: 'withdrawn' }
  /** The computer had it but the bot never took it; its chat says why. */
  | { kind: 'rejected' }
  /** It may already be in the chat, and trying again wouldn't tell. */
  | { kind: 'maybe-sent' }

function isFinalRefusal(failure: AgentSessionWriteFailure): boolean {
  return (
    failure.kind === 'refused' &&
    (failure.code === 'structured_agent_session_unsupported' ||
      agentSessionRefusalOperationState(failure.code) === 'settled-rejected')
  )
}

/** What stops a send before it goes: Orca closing, or its computer no longer being paired. */
export async function shortcutSendStopped(
  send: ShortcutSend,
  signal: AbortSignal
): Promise<ShortcutDelivery | null> {
  // The saved pairings, not the usable ones: a key the keychain won't give up yet is still paired.
  const paired = await loadStoredHostProfiles().catch(() => null)
  if (!paired || signal.aborted) {
    return { kind: 'waiting' }
  }
  return paired.some((host) => host.id === send.bot.pairedHostId) ? null : { kind: 'unpaired' }
}

/** Sent from the app, not the chat's page: that is the computer's web document and can't see the queue. */
export async function deliverShortcutSend(
  client: RpcClient,
  send: ShortcutSend,
  signal: AbortSignal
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
    // Again, as the computer may have been unpaired while it answered.
    const stopped = await shortcutSendStopped(send, signal)
    if (stopped) {
      return stopped
    }
    // One id for every try, so a computer that has the message answers without taking it twice.
    const clientOperationId = createStructuredAgentSessionOperationId(() => send.id, send.createdAt)
    const queued =
      send.triedQueued ??
      capabilities?.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY) ??
      false
    noteShortcutSendTried(send.id, { sessionId, queued })
    const result = await requestStructuredAgentSessionMutation<AgentSessionSendResult>({
      client,
      method: 'agentSession.send',
      fingerprintMethod: 'agentSession.send',
      sessionId,
      expectedRuntimeFence: null,
      fields: {
        body,
        ...agentSessionSendControlFields(queued ? { delivery: 'queue-if-active' } : {})
      },
      clientOperationId,
      timeoutMs: DELIVERY_TIMEOUT_MS
    })
    const { outcome, error } = mobileStructuredSendDelivery(result)
    if (result.status === 'accepted') {
      if (outcome === 'rejected') {
        return { kind: 'withdrawn' }
      }
      const submission = agentSessionSendSubmission(result.value)
      if (
        submission?.dispatchState === 'rejected' &&
        submission.keptAsQueuedMessageId === undefined
      ) {
        return { kind: dispatchWasWithdrawn(submission) ? 'withdrawn' : 'rejected' }
      }
      // Queued by an earlier try and since picked up, which the composer's rule calls unknown.
      const pickedUp = submission?.queuedMessageId === clientOperationId
      return { kind: outcome === 'unknown' && !pickedUp ? 'maybe-sent' : 'delivered' }
    }
    if (outcome === 'accepted') {
      return { kind: 'delivered' }
    }
    if (result.status === 'unknown' || outcome === 'unknown') {
      return { kind: 'waiting' }
    }
    // A reused id was taken by an earlier try.
    if (result.status === 'refused' && result.code === 'agent_session_operation_conflict') {
      return { kind: 'maybe-sent' }
    }
    const reason = error ?? result.message
    const unshared =
      result.status === 'failed' && result.sharedHostCode === SHARED_BOT_HOST_ERRORS.unshared
    if (unshared || isFinalRefusal(result.failure)) {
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
