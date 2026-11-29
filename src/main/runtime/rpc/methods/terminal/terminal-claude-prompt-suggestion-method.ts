import { defineStreamingMethod } from '../../core'
import { TerminalHandle } from '#shared/rpc-contract/terminal/terminal-stream-params'
import type { TerminalClaudePromptSuggestionFrame } from '#shared/terminal/stream/terminal-claude-prompt-suggestion-frame'
import { watchClaudePromptSuggestion } from '../../../terminal/output/claude-prompt-suggestion-watch'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'

// A client closes it with terminal.unsubscribe naming the request that opened it.
export const SUBSCRIBE_CLAUDE_PROMPT_SUGGESTION_METHOD = defineStreamingMethod({
  name: 'terminal.subscribeClaudePromptSuggestion',
  permission: 'workspace',
  share: 'not-shared',
  // A phone asks the host that runs the pane, as it does for the pane's own stream.
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: TerminalHandle,
  handler: async (params, ctx, emit) => {
    // Resolved first, so a stale handle throws before anything is registered.
    const ptyId = ctx.runtime.parts.records.resolveLiveLeafForHandle(params.terminal)?.ptyId
    const send = (frame: TerminalClaudePromptSuggestionFrame): void => emit(frame)
    let dispose = (): void => {}
    const id = `claude-prompt-suggestion:${ctx.connectionId ?? 'local'}:${ctx.requestId ?? ''}`
    // However it closes, it ends with one end frame: a relay holds the request open until then.
    // Addressed by its request too, so a client that closes it releases it on a shared socket.
    const stream = bindStructuredAgentSessionStream(
      ctx,
      id,
      () => {
        dispose()
        send({ type: 'end' })
      },
      ctx.requestId
    )
    if (stream.isClosed()) {
      return
    }
    dispose = watchClaudePromptSuggestion(ctx.runtime, ptyId, {
      publish: (text) => send({ type: 'suggestion', text }),
      end: () => stream.close()
    })
    if (stream.isClosed()) {
      dispose()
    }
  }
})
