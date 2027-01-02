import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import {
  terminalAgentRestartSchema,
  terminalAgentRunningSchema,
  terminalChatSavedHistorySchema,
  terminalComposerDraftSchema,
  terminalSendAcceptedSchema
} from '../host-operations/terminal-reply-schema'
import { sessionTerminalInventorySchema } from './mobile-session-terminal-reply-schema'
import { sessionWriteUnreadReplySchema } from '../../transport/rpc/rpc-uninterpreted-reply-schemas'
import { refused } from '../input-delivery/mobile-terminal-input-owner'
import { terminalQuestionSeen } from '../input-delivery/terminal-question'

export const nativeChatTerminalDraftRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.native-chat-draft',
    method: 'terminal.read',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-composer-draft', terminalComposerDraftSchema)
  })
)

// The host's own answer to whether an agent, not a bare shell, runs in a chat's terminal.
export const nativeChatTerminalAgentRunningRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.native-chat-agent-running',
    method: 'terminal.agentStatus',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-agent-running', terminalAgentRunningSchema)
  })
)

// The host's window restarts the pane's agent in place; the phone never types the command.
export const nativeChatTerminalAgentRestart = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.native-chat-agent-restart',
    method: 'terminal.restartAgent',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-agent-restart', terminalAgentRestartSchema)
  })
)

// Stop retrying: the host's watchdog makes no further automatic resume; its reply is read again by presence.
export const nativeChatAgentRestartsStop = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.native-chat-agent-restarts-stop',
    method: 'terminal.chatAgentState',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-chat-agent-state', sessionWriteUnreadReplySchema)
  })
)

// Restart with history after the session file is gone: also stops automatic resumes, like Stop retrying.
export const nativeChatAgentSavedHistoryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.native-chat-agent-saved-history',
    method: 'terminal.chatAgentState',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-chat-saved-history', terminalChatSavedHistorySchema)
  })
)

// Skip refused inventories as no news; an empty list would erase the existing strip.
export const sessionTerminalListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.list',
    method: 'terminal.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-inventory', sessionTerminalInventorySchema)
  })
)

// Keep chat writes distinct from query/accessory responders: losing a reply here means unknown delivery and forbids automatic retry.
const nativeChatWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.native-chat-write',
    method: 'terminal.send',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-send-accepted', terminalSendAcceptedSchema)
  })
)
export const nativeChatTerminalWrite: typeof nativeChatWrite = {
  ...nativeChatWrite,
  request: (client, params, options) => {
    const seen = terminalQuestionSeen(params.terminal)
    return seen
      ? nativeChatWrite.request(client, { ...params, ...seen }, options)
      : Promise.resolve(refused(params.terminal))
  }
}

// Display-mode replies are unread; resize arrives on the existing subscription, and only transport rejection reaches the caller.
export const terminalDisplayModeSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.set-display-mode-or-skip',
    method: 'terminal.setDisplayMode',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-display-mode-set', sessionWriteUnreadReplySchema)
  })
)

export const sessionTerminalRename = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.rename',
    method: 'terminal.rename',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-renamed', sessionWriteUnreadReplySchema)
  })
)

export const sessionTerminalClose = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.close',
    method: 'terminal.close',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-closed', sessionWriteUnreadReplySchema)
  })
)

// Cutover retry reads raw acceptance/error codes before returning focus/activation replies to callers.
export const sessionTerminalFocus = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'terminal.focus',
    method: 'terminal.focus',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('terminal-focused', sessionWriteUnreadReplySchema)
  })
)
