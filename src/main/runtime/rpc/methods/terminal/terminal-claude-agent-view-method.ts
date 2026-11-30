import {
  isTerminalInputPaused,
  TerminalInputPausedError
} from '../../../terminal/input/terminal-input-admission'
import { defineMethod, defineStreamingMethod } from '../../core'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { TerminalViewClaudeAgent } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { assertTerminalAgentSendable } from '../../terminal/terminal-agent-send-guard'
import {
  assertTerminalSendExactPtyBinding,
  terminalInputSourceForClient
} from './terminal-input-delivery'
import {
  CLAUDE_AGENT_VIEW_PLUGIN_OMITTED,
  CLAUDE_AGENT_VIEW_PLUGIN_REFUSED,
  type ClaudeAgentViewResult
} from '../../../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { claudePluginMissingReason } from '../../../../claude/agent-view/claude-plugin-refused-panes'

export const TERMINAL_CLAUDE_AGENT_VIEW_METHODS = [
  defineStreamingMethod({
    name: 'terminal.subscribeClaudeAgentViews',
    permission: 'workspace',
    params: null,
    handler: async (_params, ctx, emit) => {
      let dispose = () => {}
      const id = `claude-agent-views:${ctx.connectionId ?? 'local'}:${ctx.requestId ?? ''}`
      const stream = bindStructuredAgentSessionStream(ctx, id, () => dispose())
      if (stream.isClosed()) {
        return
      }
      dispose = agentHookServer.claudeAgentViews.subscribe(emit)
      if (stream.isClosed()) {
        dispose()
      }
    }
  }),
  defineMethod({
    name: 'terminal.viewClaudeAgent',
    permission: 'workspace',
    params: TerminalViewClaudeAgent,
    handler: async (params, { runtime, signal }): Promise<{ view: ClaudeAgentViewResult }> => {
      const inputSource = terminalInputSourceForClient(params.client)
      const leaf = runtime.resolveLiveLeafForHandle(params.terminal)
      const ptyId = leaf?.ptyId
      const paneKey = runtime.getLiveTerminalPaneKey(params.terminal)
      if (!ptyId || !paneKey || isTerminalInputPaused(runtime, ptyId, inputSource)) {
        return { view: { status: 'unavailable' } }
      }
      const rows = agentHookServer.getStatusSnapshotForPane(paneKey)
      if (
        !rows.some(
          (row) => row.agentType === 'claude' && row.providerSession?.id === params.sessionId
        )
      ) {
        return { view: { status: 'unsupported' } }
      }
      const assertWritable = () => {
        assertTerminalSendExactPtyBinding(runtime, params.terminal, ptyId)
      }
      try {
        const view = await agentHookServer.claudeAgentViews.view({
          paneKey,
          sessionId: params.sessionId,
          agentId: params.agentId,
          signal,
          trigger: async (input, isCurrent) => {
            const assertCurrent = () => {
              assertWritable()
              if (
                !isCurrent() ||
                !agentHookServer
                  .getStatusSnapshotForPane(paneKey)
                  .some(
                    (row) =>
                      row.agentType === 'claude' && row.providerSession?.id === params.sessionId
                  )
              ) {
                throw new Error('terminal_guard_not_writable')
              }
            }
            await assertTerminalAgentSendable({
              runtime,
              handle: params.terminal,
              assertWritable: assertCurrent
            })
            if (!(await agentHookServer.agentAcceptsInput(paneKey))) {
              throw new Error('terminal_guard_not_writable')
            }
            const status = await runtime.getTerminalAgentStatus(params.terminal)
            if (status.status === 'permission') {
              throw new Error('terminal_guard_permission')
            }
            const result = await runtime.sendTerminal(
              params.terminal,
              { text: input },
              {
                inputKind: 'driving',
                inputSource,
                signal,
                beforeWrite: async () => {
                  await assertTerminalAgentSendable({
                    runtime,
                    handle: params.terminal,
                    assertWritable: assertCurrent
                  })
                }
              }
            )
            return result.accepted
          }
        })
        const transcriptPath = rows.find(
          (row) => row.agentType === 'claude' && row.providerSession?.id === params.sessionId
        )?.providerSession?.transcriptPath
        const missing =
          view.status === 'unsupported'
            ? claudePluginMissingReason(
                paneKey,
                transcriptPath,
                runtime.getClaudeAccountHostKey(ptyId)
              )
            : null
        if (missing) {
          return {
            view: {
              status: 'unsupported',
              reason:
                missing === 'policy'
                  ? CLAUDE_AGENT_VIEW_PLUGIN_REFUSED
                  : CLAUDE_AGENT_VIEW_PLUGIN_OMITTED
            }
          }
        }
        return { view }
      } catch (error) {
        if (error instanceof Error && error.message === 'terminal_guard_permission') {
          return { view: { status: 'permission' } }
        }
        if (
          error instanceof TerminalInputPausedError ||
          (error instanceof Error &&
            ['terminal_guard_not_writable', 'terminal_guard_no_agent'].includes(error.message))
        ) {
          return { view: { status: 'unavailable' } }
        }
        throw error
      }
    }
  })
]
