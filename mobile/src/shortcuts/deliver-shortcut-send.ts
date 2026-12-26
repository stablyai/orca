import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  agentSessionSendSubmission,
  type AgentSessionSendResult
} from '../../../src/shared/agent-session/agent-session-wire'
import { AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS } from '../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalOperationState } from '../../../src/shared/agent-session/failures/agent-session-refusal-retry'
import type { AgentSessionWriteFailure } from '../../../src/shared/agent-session/failures/agent-session-write-failure'
import type { AgentJournalSubmission } from '../../../src/shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { classifyDispatchRejection } from '../../../src/shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  agentSessionSendControlFields,
  structuredAgentSessionSendBody
} from '../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { SHARED_BOT_HOST_ERRORS } from '../../../src/shared/bots/shared-bot-hosts'
import { structuredAgentSessionBlocksTooLarge } from '../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { lastWrittenHostProfiles } from '../host-catalog/host-list-mutation-queue'
import { loadStoredHostProfiles } from '../host-catalog/host-metadata-store'
import type { StoredHostProfile } from '../host-catalog/host-profile'
import { openBotHomeChat } from '../bots/core/host-bots-read'
import { translate } from '../i18n/mobile-i18n'
import { readHostStatusReply } from '../query/host-status-query'
import { mobileAgentSessionWriteNoticeText } from '../session/native-chat/agent-session/agent-session-write-notice-copy'
import {
  requestStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationCallResult
} from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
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

/** Whether the pairing the send was made under is still there; one made before they had ids has none. */
function pairingKept({ bot }: ShortcutSend, hosts: readonly StoredHostProfile[]): boolean {
  return hosts.some((host) => host.id === bot.pairedHostId && host.pairingId === bot.pairingId)
}

/** False once this launch has seen the send's pairing end, even if its computer is paired again. */
export function shortcutPairingKeptNow(send: ShortcutSend): boolean {
  const hosts = lastWrittenHostProfiles()
  return !hosts || pairingKept(send, hosts)
}

/** As `shortcutSendStopped`, without waiting to read the saved pairings. */
export function shortcutSendStoppedNow(
  send: ShortcutSend,
  signal: AbortSignal
): ShortcutDelivery | null {
  if (signal.aborted) {
    return { kind: 'waiting' }
  }
  return shortcutPairingKeptNow(send) ? null : { kind: 'unpaired' }
}

/** What stops a send before it goes: Orca closing, or the pairing it was made under ending. */
export async function shortcutSendStopped(
  send: ShortcutSend,
  signal: AbortSignal
): Promise<ShortcutDelivery | null> {
  // The saved pairings, not the usable ones: a key the keychain won't give up yet is still paired.
  const paired = await loadStoredHostProfiles().catch(() => null)
  if (!paired) {
    return { kind: 'waiting' }
  }
  const stopped = shortcutSendStoppedNow(send, signal)
  if (stopped) {
    return stopped
  }
  return pairingKept(send, paired) ? null : { kind: 'unpaired' }
}

/** The computer already has this id, so asking with the first request's choice can't send it twice. */
function hasSendAsAnotherRequest(
  result: StructuredAgentSessionMutationCallResult<AgentSessionSendResult>
): boolean {
  return (
    result.status === 'refused' &&
    result.failure.kind === 'refused' &&
    result.failure.code === 'agent_session_operation_conflict' &&
    result.failure.details?.reason === 'operationIdReused'
  )
}

function rejectionDelivery(submission: AgentJournalSubmission): ShortcutDelivery {
  const { category, kind } = classifyDispatchRejection(submission)
  // The computer gave up without learning whether the bot got it.
  if (kind === 'unconfirmed') {
    return { kind: 'maybe-sent' }
  }
  return { kind: category === 'withdrawn' ? 'withdrawn' : 'rejected' }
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
  const late: { stop: ShortcutDelivery | null } = { stop: null }
  // The last look, as a request may have waited for the computer to connect.
  const beforeSend = () => {
    late.stop = shortcutSendStoppedNow(send, signal)
    if (late.stop) {
      throw new Error('Shortcut send stopped')
    }
  }
  try {
    const opened = await openBotHomeChat(client, send.bot.botId, { ...options, beforeSend })
    if ('refusal' in opened) {
      return { kind: 'waiting', reason: opened.refusal }
    }
    const { sessionId } = opened
    // One id for every try, so a computer that has the message answers without taking it twice.
    const clientOperationId = createStructuredAgentSessionOperationId(() => send.id, send.createdAt)
    if (send.triedSessionId && send.triedSessionId !== sessionId) {
      // Either chat may have it, as a new Home takes over queued messages; sending could repeat it.
      return { kind: 'maybe-sent' }
    }
    const capabilities = readProbedHostCapabilities(await readHostStatusReply(client, options))
    // Again, as the computer may have been unpaired while it answered.
    const stopped = await shortcutSendStopped(send, signal)
    if (stopped) {
      return stopped
    }
    const queued =
      send.triedQueued ??
      capabilities?.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY) ??
      false
    const ask = (queue: boolean) =>
      requestStructuredAgentSessionMutation<AgentSessionSendResult>({
        client,
        method: 'agentSession.send',
        fingerprintMethod: 'agentSession.send',
        sessionId,
        expectedRuntimeFence: null,
        fields: {
          body,
          ...agentSessionSendControlFields(queue ? { delivery: 'queue-if-active' } : {})
        },
        clientOperationId,
        timeoutMs: DELIVERY_TIMEOUT_MS,
        // Only now is it a try: one that never went leaves nothing in doubt.
        beforeSend: () => {
          beforeSend()
          noteShortcutSendTried(send.id, { sessionId, queued: queue })
        }
      })
    let result = await ask(queued)
    if (!late.stop && hasSendAsAnotherRequest(result)) {
      result = await ask(!queued)
    }
    if (late.stop) {
      return late.stop
    }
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
        return rejectionDelivery(submission)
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
    // Once stopped, what is saved may be a newer run's try.
    if (!send.triedSessionId && !signal.aborted) {
      noteShortcutSendTried(send.id, null)
    }
    // Only the computer's own refusal says more than "can't reach it".
    return result.failure.kind === 'refused' ? { kind: 'waiting', reason } : { kind: 'waiting' }
  } catch (error) {
    if (late.stop) {
      return late.stop
    }
    console.warn('[shortcuts] message not sent', error)
    return { kind: 'waiting' }
  }
}
