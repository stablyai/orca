import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '#shared/orchestration/orchestration-timing-budgets'
import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { SessionTabClosingPart } from '../../../session-lifecycle/close/session-tab-closing-part'
import type { TerminalInputPart } from '../../../terminal/input/terminal-input-part'
import type { MobileTerminals } from '../../../terminal/launch/mobile-terminals-contract'
import type { LaunchedAgentReadinessRuntime } from '../../../terminal/wait/launched-agent-composer-readiness'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RestoredPanes } from '../../../session-lifecycle/restored-panes-contract'
import { paneConversation, paneLiveSessions } from './pane-runs-conversation'
import { sendRestartContinuePrompt } from './restart-continue-prompt'
import type { TerminalWorkerRestartResumeDeps } from './terminal-worker-restart-resume'

type ReopenedWorkerRuntime = Pick<LaunchedAgentReadinessRuntime, 'parts'> & {
  parts: {
    records: Pick<
      TerminalRecordsPart,
      'getTerminalPaneKey' | 'getTerminalProcessIncarnation' | 'getTerminalHandleForPaneKey'
    >
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getOrchestrationDispatchAuthority' | 'getExistingOrchestrationDb'
    >
    agents: Pick<PaneAgentsPart, 'getAgentStatusRowsForPane'>
    input: Pick<TerminalInputPart, 'sendTerminalAgentPrompt'>
    tabClose: Pick<SessionTabClosingPart, 'closeTerminal'>
    restoredPanes: Pick<RestoredPanes, 'ensureRestoredPaneStarted'>
  }
}

type TerminalSteps =
  | 'getDb'
  | 'closeTerminal'
  | 'setTimer'
  | 'reopen'
  | 'startPane'
  | 'terminalAuthority'
  | 'handleForPane'
  | 'paneConversation'
  | 'paneSessions'
  | 'waitForAgentReady'
  | 'sendPrompt'

/** How a resumed worker comes back: the way a follow-up reopens a closed one, in its own conversation. */
export function reopenedWorkerTerminals(
  runtime: ReopenedWorkerRuntime,
  mobileTerminals: Pick<MobileTerminals, 'resumeAgentSessionInWorkspace'>
): Pick<TerminalWorkerRestartResumeDeps, TerminalSteps> {
  return {
    getDb: () => runtime.parts.orchestration.getExistingOrchestrationDb(),
    closeTerminal: (handle) => runtime.parts.tabClose.closeTerminal(handle),
    setTimer: startUnrefTimeout,
    reopen: async (worktreeId, session, mutationId) => {
      const { reopenWorkerTerminal } =
        await import('../../../rpc/methods/orchestration/worker/follow-up/worker-follow-up-placement')
      return reopenWorkerTerminal(mobileTerminals, worktreeId, session, mutationId)
    },
    startPane: async (worktreeId, paneKey, { agent, providerSession }) => {
      const pane = parsePaneKey(paneKey)
      const started =
        pane &&
        (await runtime.parts.restoredPanes.ensureRestoredPaneStarted(
          { worktreeId, tabId: pane.tabId, leafId: pane.leafId },
          { automatic: true, reboot: { agent, providerSession, onResume: () => {} } }
        ))
      return !!started
    },
    terminalAuthority: (handle) => {
      const authority = runtime.parts.orchestration.getOrchestrationDispatchAuthority(handle)
      const paneKey = authority?.paneKey ?? runtime.parts.records.getTerminalPaneKey(handle)
      const processIncarnation =
        authority?.processIncarnation ?? runtime.parts.records.getTerminalProcessIncarnation(handle)
      return paneKey && processIncarnation
        ? {
            paneKey,
            processIncarnation,
            ...(authority?.hostScope ? { hostScope: JSON.stringify(authority.hostScope) } : {})
          }
        : null
    },
    handleForPane: (paneKey) => runtime.parts.records.getTerminalHandleForPaneKey(paneKey),
    paneConversation: (paneKey, sessionId) =>
      paneConversation(runtime.parts.agents, paneKey, sessionId),
    paneSessions: (paneKey) => paneLiveSessions(runtime.parts.agents, paneKey),
    // A resumed agent is a fresh launch: its composer must be up, or it drops the prompt.
    waitForAgentReady: async (handle, agent) => {
      const { waitForWorkerAgentReady } =
        await import('../../../terminal/wait/launched-agent-composer-readiness')
      return waitForWorkerAgentReady(runtime, handle, {
        agent,
        reusesTerminal: false,
        timeoutMs: ORCHESTRATION_READINESS_TIMEOUT_MS
      }).then(
        (wait) => wait.satisfied,
        () => false
      )
    },
    sendPrompt: (handle, prompt, requestId, onSubmitted) =>
      sendRestartContinuePrompt(
        runtime.parts.input,
        handle,
        prompt,
        requestId,
        undefined,
        onSubmitted
      )
  }
}
