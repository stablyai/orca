import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'
import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import type { AgentMailPart } from '../../mailbox/agent-mail-part'
import type { PtyHostPart } from '../../../terminal/lifecycle/pty-host-part'
import type { PtyRegistryPart } from '../../../terminal/lifecycle/pty-registry-part'
import type { TerminalQueriesPart } from '../../../terminal/query/terminal-queries-part'
import type { StructuredSessionSurfaceRuntime } from '../../../agent-session/lifecycle/structured-agent-session-close'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { SessionTabClosingPart } from '../../../session-lifecycle/close/session-tab-closing-part'
import type { ChatHostRuntime } from '../../../session-tabs/chat/structured-chat-host-contract'
import type { SessionTabLists } from '../../../session-tabs/publication/session-tab-lists-contract'
import type { RuntimeWorkspacesPart } from '../../../workspaces/runtime-workspaces-part'
import type { AgentWorkersPart } from '../../workers/agent-workers-part'

/** What looking at a worker needs, here or on its server; has no local close. */
export type WorkerObservationRuntime = ChatHostRuntime & {
  parts: {
    records: Pick<
      TerminalRecordsPart,
      | 'resolveTerminalHandleByProcessIncarnation'
      | 'getTerminalPaneKey'
      | 'getTerminalProcessIncarnation'
    >
    orchestration: Pick<
      RuntimeOrchestrationPart,
      | 'resolveOrchestrationWorkerServer'
      | 'callOrchestrationWorkerServer'
      | 'getOrchestrationFleetAgentStatusSnapshot'
      | 'getOrchestrationDb'
      | 'getOrchestrationDispatchAuthority'
    >
    agents: Pick<PaneAgentsPart, 'checkTerminalAgentPresence'>
    ptyHost: Pick<PtyHostPart, 'inspectTerminalProcessIncarnationLiveness'>
    queries: Pick<TerminalQueriesPart, 'showTerminal'>
    registry: Pick<PtyRegistryPart, 'getTerminalLivenessVerdict'>
  }
}

/** Closes the terminals bound to a worker: its setup, its configured tabs and those it created. */
export type BoundTerminalCloseRuntime = {
  parts: {
    records: Pick<TerminalRecordsPart, 'getTerminalPaneKey' | 'getTerminalHandleForPaneKey'>
    tabClose: Pick<SessionTabClosingPart, 'closeTerminal'>
    workers: Pick<AgentWorkersPart, 'isSetupTerminalRunning'>
  }
}

/** Archives a worker's output, then closes its terminal or chat and what is bound to it. */
export type WorkerTerminalReleaseRuntime = WorkerObservationRuntime &
  BoundTerminalCloseRuntime &
  StructuredSessionSurfaceRuntime & {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDb'>
      mail: Pick<AgentMailPart, 'forgetStructuredSessionMail' | 'notifyMessageArrived'>
      workers: Pick<AgentWorkersPart, 'getExactWorkerProviderSession' | 'isWorkerAgentInTurn'>
      tabs: Pick<SessionTabLists, 'listMobileSessionTabs'>
      workspaces: Pick<RuntimeWorkspacesPart, 'savedTabsForWorktree' | 'sleepWorkspaces'>
    }
  }
