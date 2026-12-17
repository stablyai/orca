import { defineMethod, defineStreamingMethod } from '../../core'
import {
  TerminalSubscribePromptQueues,
  TerminalUpdatePromptQueue
} from '../../../../../shared/rpc-contract/terminal/terminal-prompt-queue-params'
import {
  TERMINAL_PROMPT_QUEUE_SUBSCRIBE_METHOD,
  TERMINAL_PROMPT_QUEUE_UPDATE_METHOD,
  type TerminalPromptQueueUpdateResult
} from '../../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'

/** The queues live on the host that owns the terminals; every client reads and edits the same ones. */
export const TERMINAL_PROMPT_QUEUE_METHODS = [
  defineStreamingMethod({
    name: TERMINAL_PROMPT_QUEUE_SUBSCRIBE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: TerminalSubscribePromptQueues,
    handler: async (params, ctx, emit) => {
      let dispose = (): void => {}
      const id = `prompt-queues:${ctx.connectionId ?? 'local'}:${ctx.requestId ?? params.subscriberId ?? ''}`
      const stream = bindStructuredAgentSessionStream(ctx, id, () => dispose())
      if (stream.isClosed()) {
        return
      }
      const engine = ctx.runtime.terminalPromptQueues
      const unsubscribe = engine.subscribe(emit)
      dispose = () => {
        unsubscribe()
        if (params.subscriberId) {
          engine.releaseSubscriber(params.subscriberId)
        }
      }
      if (stream.isClosed()) {
        dispose()
      }
    }
  }),
  defineMethod({
    name: TERMINAL_PROMPT_QUEUE_UPDATE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: TerminalUpdatePromptQueue,
    handler: async (params, { runtime }): Promise<TerminalPromptQueueUpdateResult> => {
      let paneKey: string
      try {
        paneKey = makePaneKey(params.tabId, params.leafId)
      } catch {
        return { ok: false, refused: 'no-terminal', snapshot: null }
      }
      return runtime.terminalPromptQueues.update(paneKey, params.op)
    }
  })
]
