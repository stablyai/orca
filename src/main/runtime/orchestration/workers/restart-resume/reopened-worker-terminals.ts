import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '#shared/orchestration/orchestration-timing-budgets'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { MobileTerminals } from '../../../terminal/launch/mobile-terminals-contract'
import type { LaunchedAgentReadinessRuntime } from '../../../terminal/wait/launched-agent-composer-readiness'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { newDispatchCapability } from '../../db/worker-dispatch/worker-dispatch-capability'
import { paneConversation, paneLiveSessions } from './pane-runs-conversation'
import { sendRestartContinuePrompt } from './restart-continue-prompt'
import type { TerminalWorkerRestartResumeDeps } from './terminal-worker-restart-resume'

type ReopenedWorkerRuntime = Pick<
  OrcaRuntimeService,
  | 'getOrchestrationDispatchAuthority'
  | 'getTerminalPaneKey'
  | 'getTerminalProcessIncarnation'
  | 'getTerminalHandleForPaneKey'
  | 'getAgentStatusRowsForPane'
  | 'waitForTerminal'
  | 'sendTerminalAgentPrompt'
  | 'getExistingOrchestrationDb'
  | 'closeTerminal'
> &
  Pick<LaunchedAgentReadinessRuntime, 'parts'>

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
    getDb: () => runtime.getExistingOrchestrationDb(),
    closeTerminal: (handle) => runtime.closeTerminal(handle),
    setTimer: startUnrefTimeout,
    reopen: async (worktreeId, session, mutationId) => {
      const { reopenWorkerTerminal } =
        await import('../../../rpc/methods/orchestration/worker/follow-up/worker-follow-up-placement')
      const { env, hash } = newDispatchCapability(session.agent)
      const opened = await reopenWorkerTerminal(
        mobileTerminals,
        worktreeId,
        session,
        mutationId,
        env
      )
      return opened && { handle: opened.handle, capabilityHash: hash }
    },
    terminalAuthority: (handle) => {
      const authority = runtime.getOrchestrationDispatchAuthority(handle)
      const paneKey = authority?.paneKey ?? runtime.getTerminalPaneKey(handle)
      const processIncarnation =
        authority?.processIncarnation ?? runtime.getTerminalProcessIncarnation(handle)
      return paneKey && processIncarnation
        ? {
            paneKey,
            processIncarnation,
            ...(authority?.hostScope ? { hostScope: JSON.stringify(authority.hostScope) } : {})
          }
        : null
    },
    handleForPane: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey),
    paneConversation: (paneKey, sessionId) => paneConversation(runtime, paneKey, sessionId),
    paneSessions: (paneKey) => paneLiveSessions(runtime, paneKey),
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
      sendRestartContinuePrompt(runtime, handle, prompt, requestId)
  }
}
