import { defineMethod } from '../../core'
import {
  TerminalChatAgentState,
  TerminalRestartAgent
} from '#shared/rpc-contract/terminal/terminal-viewport-schemas-params'
import { getRuntimeDesktopSurface } from '../../../construction/runtime-desktop-surface'
import type {
  PaneAgentRestartReply,
  PaneAgentRestartResult,
  PaneAgentRestartTerminal
} from '#shared/native-chat/agent-presence/pane-agent-restart-contract'
import type { ChatAgentWatchdogState } from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'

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
      const stateNow = (): Promise<ChatAgentWatchdogState | null> =>
        params.terminal
          ? runtime.parts.restarts.chatAgentStateForHandle(params.terminal)
          : runtime.parts.restarts.chatAgentStateForPaneKey(params.paneKey ?? '')
      if (params.sessionId !== undefined) {
        // Another recovery moved the chat to a different conversation: neither its retries nor its text are this one's.
        const before = await stateNow()
        if (before?.sessionId !== params.sessionId) {
          return params.history ? { chatAgent: before, history: null } : { chatAgent: before }
        }
      }
      // A restart with history that finds none is never sent, so it leaves the automatic resumes running.
      const history = params.history
        ? await runtime.parts.restarts.chatAgentSavedHistory(params)
        : undefined
      if (params.cancelRestart && history !== null) {
        if (params.terminal) {
          await runtime.parts.restarts.cancelChatAgentAutoRestart(params.terminal, params.sessionId)
        } else if (params.paneKey) {
          await runtime.parts.restarts.cancelChatAgentAutoRestartForPaneKey(
            params.paneKey,
            params.sessionId
          )
        }
      }
      const chatAgent = await stateNow()
      return history === undefined ? { chatAgent } : { chatAgent, history }
    }
  }),
  defineMethod({
    name: 'terminal.restartAgent',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: TerminalRestartAgent,
    handler: async (params, { runtime }): Promise<{ restart: PaneAgentRestartResult }> => {
      // A pane its window keeps after the shell's verified exit still restarts there. The terminal is taken with
      // the pane, before any await: the restart is for this one, not whatever runs there once it acts.
      const livePaneKey = runtime.parts.records.getLiveTerminalPaneKey(params.terminal)
      const livePtyId = livePaneKey
        ? runtime.parts.records.resolveLiveLeafForHandle(params.terminal)?.ptyId
        : null
      const paneKey =
        livePaneKey ??
        (runtime.parts.registry.getTerminalLivenessVerdict(params.terminal)?.status === 'exited'
          ? runtime.parts.records.getTerminalPaneKey(params.terminal)
          : null)
      const expectedTerminal: PaneAgentRestartTerminal | null = livePaneKey
        ? livePtyId
          ? { ptyId: livePtyId }
          : null
        : { ptyId: null }
      // The user's own Resume or Start new replaces any automatic resume still waiting to run.
      await runtime.parts.restarts.cancelChatAgentAutoRestart(params.terminal)
      if (!paneKey) {
        return { restart: { ok: false, reason: 'pane_unavailable' } }
      }
      // After an Orca restart the chat may know no session: the watchdog's saved one and its recipe stand in.
      const record = await runtime.parts.restarts.chatAgentResumeRecord(params.terminal)
      const saved = record?.state.agent === params.agent ? record : null
      const sessionId =
        params.sessionId ?? (params.mode === 'resume' ? saved?.state.sessionId : null) ?? null
      // A fresh start keeps the agent's recipe too; a resume only that session's.
      const request = {
        mode: params.mode,
        agent: params.agent,
        sessionId,
        transcriptPath: params.transcriptPath,
        ...(saved?.launchConfig && (params.mode === 'fresh' || saved.state.sessionId === sessionId)
          ? { launchConfig: saved.launchConfig }
          : {}),
        ...(expectedTerminal ? { expectedTerminal } : {})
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
            payload: { paneKey, ...request },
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
