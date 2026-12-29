import { defineMethod } from '../../core'
import {
  TerminalChatAgentState,
  TerminalRestartAgent
} from '#shared/rpc-contract/terminal/terminal-viewport-schemas-params'
import { getRuntimeDesktopSurface } from '../../../construction/runtime-desktop-surface'
import type {
  PaneAgentRestartReply,
  PaneAgentRestartResult
} from '#shared/native-chat/agent-presence/pane-agent-restart-contract'

const PANE_AGENT_RESTART_TIMEOUT_MS = 15_000

// A window restarts a pane it has mounted, as an account switch does; any other pane the host restarts.
export const TERMINAL_RESTART_AGENT_METHODS = [
  // A chat's watchdog verdict, by a window's pane key or a client's terminal handle; also stops automatic resumes.
  defineMethod({
    name: 'terminal.chatAgentState',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: TerminalChatAgentState,
    handler: async (params, { runtime }) => {
      if (params.cancelRestart) {
        await runtime.parts.restarts.cancelChatAgentAutoRestart(params)
      }
      const chatAgent = params.terminal
        ? await runtime.parts.restarts.chatAgentStateForHandle(params.terminal)
        : await runtime.parts.restarts.chatAgentStateForPaneKey(params.paneKey ?? '')
      return params.history
        ? { chatAgent, history: await runtime.parts.restarts.chatAgentSavedHistory(params) }
        : { chatAgent }
    }
  }),
  defineMethod({
    name: 'terminal.restartAgent',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: TerminalRestartAgent,
    handler: async (params, { runtime }): Promise<{ restart: PaneAgentRestartResult }> => {
      const paneKey = runtime.parts.records.getLiveTerminalPaneKey(params.terminal)
      // Read before awaiting: a pane that got a new terminal meanwhile is not restarted again.
      const ptyId = runtime.parts.records.resolveLiveLeafForHandle(params.terminal)?.ptyId
      // The user's own Resume or Start new replaces any automatic resume still waiting to run.
      await runtime.parts.restarts.cancelChatAgentAutoRestart({ terminal: params.terminal })
      // A pane with no terminal before the await carries no identity to check, so a terminal started meanwhile refuses here.
      const startedMeanwhile =
        !ptyId && runtime.parts.records.resolveLiveLeafForHandle(params.terminal)?.ptyId
      if (!paneKey || startedMeanwhile) {
        return { restart: { ok: false, reason: 'pane_unavailable' } }
      }
      // After an Orca restart the chat may know no session: the watchdog's saved one and its recipe stand in.
      const record =
        params.mode === 'resume'
          ? runtime.parts.restarts.chatAgentResumeRecord(params.terminal)
          : null
      const saved = record?.state.agent === params.agent ? record : null
      const sessionId = params.sessionId ?? saved?.state.sessionId ?? null
      const sameSession = saved?.state.sessionId === sessionId ? saved : null
      const request = {
        mode: params.mode,
        agent: params.agent,
        sessionId,
        // Some agents resume only from their session file, which a phone does not know.
        transcriptPath: params.transcriptPath ?? sameSession?.state.transcriptPath ?? null,
        ...(sameSession?.launchConfig ? { launchConfig: sameSession.launchConfig } : {})
      }
      let windowId: number | null = null
      try {
        windowId = runtime.parts.window.graphAuthority.requireLiveWindowId()
      } catch {
        // A serve host has no window: it restarts the pane itself.
      }
      if (windowId !== null) {
        const reply = await getRuntimeDesktopSurface().requestRenderer<PaneAgentRestartReply>(
          windowId,
          {
            channel: 'terminal:requestPaneAgentRestart',
            replyChannel: 'terminal:paneAgentRestartReply',
            payload: { paneKey, ...(ptyId ? { ptyId } : {}), ...request },
            timeoutMs: PANE_AGENT_RESTART_TIMEOUT_MS,
            timeoutMessage: 'Agent restart timed out'
          }
        )
        if (reply.result.ok || reply.result.reason !== 'pane_unavailable') {
          return { restart: reply.result }
        }
      }
      return {
        restart: await runtime.parts.restarts.restartPaneAgentOnHost(params.terminal, request)
      }
    }
  })
]
