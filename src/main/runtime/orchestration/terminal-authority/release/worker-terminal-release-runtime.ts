import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { PtyRegistryPart } from '../../../terminal/lifecycle/pty-registry-part'
import type { TerminalQueriesPart } from '../../../terminal/query/terminal-queries-part'
import type { StructuredSessionSurfaceRuntime } from '../../../agent-session/lifecycle/structured-agent-session-close'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { SessionTabClosingPart } from '../../../session-lifecycle/close/session-tab-closing-part'
import type { SessionTabLists } from '../../../session-tabs/publication/session-tab-lists-contract'
import type { AgentWorkersPart } from '../../workers/agent-workers-part'

/** What looking at a worker needs, here or on its server; has no local close. */
export type WorkerObservationRuntime = Pick<
  OrcaRuntimeService,
  | 'resolveOrchestrationWorkerServer'
  | 'callOrchestrationWorkerServer'
  | 'getOrchestrationFleetAgentStatusSnapshot'
  | 'getOrchestrationDb'
  | 'resolveTerminalHandleByProcessIncarnation'
  | 'getTerminalPaneKey'
  | 'getTerminalProcessIncarnation'
  | 'getOrchestrationDispatchAuthority'
  | 'ensureStructuredAgentSessionHost'
  | 'inspectTerminalProcessIncarnationLiveness'
> & {
  parts: {
    agents: Pick<PaneAgentsPart, 'checkTerminalAgentPresence'>
    queries: Pick<TerminalQueriesPart, 'showTerminal'>
    registry: Pick<PtyRegistryPart, 'getTerminalLivenessVerdict'>
  }
}

/** Closes the terminals bound to a worker: its setup, its configured tabs and those it created. */
export type BoundTerminalCloseRuntime = Pick<
  OrcaRuntimeService,
  'getTerminalPaneKey' | 'getTerminalHandleForPaneKey'
> & {
  parts: {
    tabClose: Pick<SessionTabClosingPart, 'closeTerminal'>
    workers: Pick<AgentWorkersPart, 'isSetupTerminalRunning'>
  }
}

/** Archives a worker's output, then closes its terminal or chat and what is bound to it. */
export type WorkerTerminalReleaseRuntime = WorkerObservationRuntime &
  BoundTerminalCloseRuntime &
  StructuredSessionSurfaceRuntime &
  Pick<
    OrcaRuntimeService,
    'forgetStructuredSessionMail' | 'getExistingOrchestrationDb' | 'notifyMessageArrived'
  > & {
    parts: {
      workers: Pick<AgentWorkersPart, 'getExactWorkerProviderSession' | 'isWorkerAgentInTurn'>
      tabs: Pick<SessionTabLists, 'listMobileSessionTabs'>
    }
  } &
  // Lower runtime layers declare none of these; without them a release closes its chat.
  Partial<Pick<OrcaRuntimeService, 'sleepWorkspaces' | 'bots' | 'savedTabsForWorktree'>>
