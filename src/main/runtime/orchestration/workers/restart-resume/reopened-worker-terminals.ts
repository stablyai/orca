import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '#shared/orchestration/orchestration-timing-budgets'
import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { SessionTabClosingPart } from '../../../session-lifecycle/close/session-tab-closing-part'
import type { TerminalInputPart } from '../../../terminal/input/terminal-input-part'
import type { MobileTerminals } from '../../../terminal/launch/mobile-terminals-contract'
import type { LaunchedAgentReadinessRuntime } from '../../../terminal/wait/launched-agent-composer-readiness'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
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
  }
}

type TerminalSteps =
  | 'getDb'
  | 'closeTerminal'
  | 'setTimer'
  | 'reopen'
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
    // Why the origin start's account: another account lacks the conversation, and an in-place
    // follow-up that owns the terminal now records none for the recipe to carry.
    reopen: async (worktreeId, session, dispatchId) => {
      const [{ reopenWorkerTerminal }, { workerStartAccount }] = await Promise.all([
        import('../../../rpc/methods/orchestration/worker/follow-up/worker-follow-up-placement'),
        import('../../../rpc/methods/orchestration/worker/follow-up/worker-earlier-work')
      ])
      const db = runtime.parts.orchestration.getExistingOrchestrationDb()
      const origin =
        db?.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.origin_dispatch_id
      return reopenWorkerTerminal(
        mobileTerminals,
        worktreeId,
        session,
        `${dispatchId}:restart-resume`,
        workerStartAccount(db, origin ?? dispatchId)
      )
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
    sendPrompt: (handle, prompt, requestId) =>
      sendRestartContinuePrompt(runtime.parts.input, handle, prompt, requestId)
  }
}
