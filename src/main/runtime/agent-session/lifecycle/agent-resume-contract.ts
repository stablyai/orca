import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { SleptMailRecord } from '../../orchestration/mailbox/routing/mail-wake-obligation'
import type { SleepingMailScope } from '../../orchestration/mailbox/routing/sleeping-mail-passes'
import type { SleptAgentPanes } from '../../orchestration/mailbox/routing/slept-agent-panes'
import type { SleptAgentWakes } from '../../orchestration/mailbox/routing/slept-agent-wakes'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { Late } from '../../parts/late'
import type { AgentSessionResumeClaims } from '../../session-lifecycle/projection/agent-session-resume-claims'
import type { PaneMoveResumeRecords } from '../../session-lifecycle/projection/pane-move-resume-record'
import type { PaneOwnedResume } from '../../session-lifecycle/projection/pane-owned-resume'
import type { ProviderSessionHolders } from '../../session-lifecycle/projection/provider-session-holders'
import type { RestoredPanes } from '../../session-lifecycle/restored-panes-contract'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { TerminalLaunches } from '../../terminal/launch/terminal-launches-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalOutput } from '../../terminal/output/terminal-output-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { WorktreeSleepResumeCapturer } from '../../terminal/stop/worktree-sleep-resume-capture'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { RuntimeWorkspaces } from '../../workspaces/runtime-workspaces-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { PaneAgents } from '../status/pane-agents-contract'

/** Agents asleep in their panes, and waking them. */
export type AgentResume = {
  readonly agentSessionResumeClaims: AgentSessionResumeClaims
  readonly providerSessionHolders: ProviderSessionHolders
  readonly paneOwnedResume: PaneOwnedResume
  readonly paneMoveResumeRecords: PaneMoveResumeRecords
  readonly sleepResumeRecords: WorktreeSleepResumeCapturer
  readonly sleptAgents: SleptAgentPanes
  readonly sleptAgentWakes: SleptAgentWakes

  /** A phone's wake, queued: it waits out a sleep still running, and a delete cancels it. Never rejects. */
  queueSleepingAgentWake(worktreeId: string): Promise<void>
  inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T>
  sleepingMailRecord(paneKey: string): SleptMailRecord | null
  owesAnySleepingMail(): boolean
  publishSleepingMail(scope?: SleepingMailScope): void
  requestSleptMailboxWake(mailbox: string, reservedTypes?: ReadonlySet<string>): void
  retrySleptMailboxWakes(paneKey?: string, hostEdge?: boolean | string): void
  /** Sends the whole held set again, for a window that may have missed changes. */
  resendSleepingMailWorktrees(): void
  wakeSleptAgentHandle(
    handle: string,
    bounds: {
      signal?: AbortSignal
      timeoutMs?: number
    }
  ): Promise<string> | null
  /** Agent Sleep never takes an agent owed orchestration mail or one a Dispatch is still handing work to. */
  assertAgentSleepAdmitted(ptyId: string): void
}

export type AgentResumeDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  sessions: SavedSessions
  output: TerminalOutput
  agents: PaneAgents
  input: TerminalInput
  mail: AgentMail
  restoredPanes: RestoredPanes
  launches: TerminalLaunches

  workspaces: Late<RuntimeWorkspaces, 'workspaceSleep'>
}

/** What the runtime service offers its callers from here. */
export const AGENT_RESUME_API = [
  'agentSessionResumeClaims',
  'assertAgentSleepAdmitted',
  'forgetHookStatusResume',
  'forgetRefusedSavedResume',
  'inResumeRecordOrder',
  'quitResumeRecordsFor',
  'readSavedResumeSource',
  'readSleepingMailHold',
  'recordHookStatusResume',
  'resendSleepingMailWorktrees',
  'resolveTerminalResumeScopeByPtyId',
  'resolveTerminalResumeScopeForHandle',
  'resumeSleptPane',
  'resumeSleptWorkspaceAgents',
  'retireExitedPaneResume',
  'retireStrandedSleepRecords',
  'retrySleptMailboxWakes',
  'shutdownReconnectFactsFor',
  'sleptAgentHandleForPane',
  'sleptAgentWakes',
  'sleptAgents',
  'wakeRecordsForWorktree',
  'wakeSleptAgentHandle',
  'wakeWindowHibernatedAgents'
] as const
