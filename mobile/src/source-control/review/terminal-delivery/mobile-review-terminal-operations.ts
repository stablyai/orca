import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import {
  reviewCreatedTerminalSchema,
  reviewTerminalAwaitsAnswerSchema,
  reviewTerminalSendAcceptedSchema,
  reviewTerminalTabsSchema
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
export const reviewTerminalSendRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.send-review-prompt',
    method: 'terminal.send',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-send-accepted', reviewTerminalSendAcceptedSchema)
  })
)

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

// This reader needs sendable terminal tabs; file-only and whole-snapshot readers cannot replace it.
export const reviewTerminalListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'session.review-terminal-list',
    method: 'session.tabs.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('review-terminal-tabs', reviewTerminalTabsSchema)
  })
)
