import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { sendRememberedWrite } from '../../../transport/rpc/remembered-write'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { TERMINAL_HIDDEN } from '#shared/terminal/input/terminal-question'
import { waitForRpcClientReconnected } from '../../../transport/rpc/rpc-client-reconnect-wait'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { sendMobileStructuredAgentSessionMessage } from '../../../session/native-chat/agent-session/mobile-structured-agent-session-send'
import { structuredSessionOperationId } from '../../../session/native-chat/agent-session/structured-session-operation-id'
import { readSendTerms } from '../../../session/native-chat/composer/delivery/left-queued-messages'
import { unconfirmedSendMessage } from '../../../session/native-chat/composer/delivery/use-mobile-native-chat-unconfirmed-sends'
import {
  reviewCreatedTerminalSchema,
  reviewTerminalAwaitsAnswerSchema,
  reviewTerminalSendAcceptedSchema,
  reviewNotesTargetsSchema
} from './review-terminal-reply-schema'

// Require a readable terminal handle: an accepted create alone cannot address the following prompt send.
export const reviewTerminalCreateRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'session.create-review-terminal',
    method: 'session.tabs.createTerminal',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('created-terminal-tab', reviewCreatedTerminalSchema)
  })
)

// An accepted send may still report a locked terminal; preserve that distinction from RPC refusal.
const reviewTerminalSendRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.send-review-prompt',
    method: 'terminal.send',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-send-accepted', reviewTerminalSendAcceptedSchema)
  })
)

// The screen shows it as busy while it waits.
const SEND_RECONNECT_WAIT_MS = 30_000

/** Types text into an agent's terminal once: a lost reply is asked for, never typed again. False when input is locked. */
export async function sendReviewTerminalText(
  client: RpcClient,
  { terminal, text }: { terminal: string; text: string },
  refusalFallback: string,
  options?: SendRequestOptions
): Promise<boolean> {
  const { reply } = await sendRememberedWrite(
    client,
    {
      method: reviewTerminalSendRun.operation.method,
      options,
      reconnectWaitMs: SEND_RECONNECT_WAIT_MS
    },
    (host, clientWriteId) =>
      reviewTerminalSendRun.request(
        host,
        {
          terminal,
          text,
          enter: true,
          clientWriteId,
          interactivePromptSeen: null,
          screenQuestionSeen: TERMINAL_HIDDEN
        },
        options
      )
  )
  return interpretOrThrowRefusalMessage(
    () => reviewTerminalSendRun.interpret(reply),
    refusalFallback
  )
}

type ReviewChatSend = { clientMessageId: string; delivery?: 'queue-if-active' }

// Outlives the screen: the person leaves it to check the chat. The host compares delivery too, so both stay.
const unconfirmedChatSends = new Map<string, ReviewChatSend>()

/** Sends notes to a chat as its own box would now. Throws the reason when they did not get there, or may not have. */
export async function sendReviewChatMessage(
  client: RpcClient,
  { sessionId, noteIds, text }: { sessionId: string; noteIds: readonly string[]; text: string },
  refusalFallback: string
): Promise<void> {
  const terms = await readSendTerms(client, sessionId, false)
  if (!terms) {
    throw new Error(refusalFallback)
  }
  let refusal = refusalFallback
  const sendKey = JSON.stringify([sessionId, noteIds, text])
  const message: ReviewChatSend = unconfirmedChatSends.get(sendKey) ?? {
    clientMessageId: structuredSessionOperationId(),
    ...(terms.keepsQueue && terms.queues ? { delivery: 'queue-if-active' as const } : {})
  }
  unconfirmedChatSends.set(sendKey, message)
  const send = () =>
    sendMobileStructuredAgentSessionMessage({
      client,
      sessionId,
      expectedRuntimeFence: terms.fence,
      text,
      attachments: [],
      ...message,
      onError: (reason) => {
        refusal = reason
      }
    })
  let outcome = await send()
  // The host takes a message id once, so asking again after a lost reply never doubles it.
  if (
    outcome === 'unknown' &&
    (await waitForRpcClientReconnected(client, SEND_RECONNECT_WAIT_MS))
  ) {
    outcome = await send()
  }
  if (outcome === 'unknown') {
    throw new Error(unconfirmedSendMessage())
  }
  unconfirmedChatSends.delete(sendKey)
  if (outcome !== 'accepted' && outcome !== 'queued') {
    throw new Error(refusal)
  }
}

// Outlasts the host's own 2 s screen read, so a slow answer still counts.
const AWAITS_ANSWER_TIMEOUT_MS = 5_000

const reviewTerminalAwaitsAnswerRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.review-agent-awaits-answer',
    method: 'terminal.agentStatus',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-awaits-answer', reviewTerminalAwaitsAnswerSchema)
  })
)

/** Only the host's word holds a send back: a refusal, timeout or unreadable reply lets it go. */
export async function reviewTerminalAwaitsAnswer(
  client: Parameters<typeof reviewTerminalAwaitsAnswerRead.request>[0],
  terminal: string
): Promise<boolean> {
  try {
    const response = await reviewTerminalAwaitsAnswerRead.request(
      client,
      { terminal, retryForegroundWrappers: false },
      { timeoutMs: AWAITS_ANSWER_TIMEOUT_MS, budgetSpansConnect: true }
    )
    const read = reviewTerminalAwaitsAnswerRead.interpret(response)
    return read.accepted && read.value
  } catch {
    return false
  }
}

// This reader needs tabs that take text; file-only and whole-snapshot readers cannot replace it.
export const reviewNotesTargetsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'session.review-notes-targets',
    method: 'session.tabs.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('review-notes-targets', reviewNotesTargetsSchema)
  })
)
