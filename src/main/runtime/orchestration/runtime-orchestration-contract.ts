import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { RuntimeOrchestrationEnvelope } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { AgentUsageLimits } from '../agent-session/agent-usage-limits-contract'
import type { RuntimeBots } from '../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { Late } from '../parts/late'
import type { RuntimeInputs } from '../parts/runtime-inputs'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { ClaudeAgentTeamsService } from '../terminal/agent-teams/claude-agent-teams-service'
import type { TerminalInput } from '../terminal/input/terminal-input-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { TerminalIdentityReadContext } from '../terminal/query/terminal-identity-read-context'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { MainSurfaces } from '../terminal/surface/main-surfaces-contract'
import type { CrewActivity } from './crew/crew-activity-contract'
import type { CrewChanges } from './crew/crew-changes'
import type { CrewDatabaseWatch } from './crew/crew-database-watch'
import type { RuntimeAgentOrchestrationDependencies } from './crew/runtime-agent-orchestration-projection'
import type { OrchestrationDatabase } from './db/orchestration-database'
import type { OrchestrationDb } from './db/orchestration-db'
import type {
  OrchestrationEnvironmentCallOptions,
  OrchestrationWorkerServer
} from './federation/environment-transport'
import type { LazyRuntimeOrchestrationFederation } from './federation/lazy-runtime-orchestration-federation'
import type { AgentMail } from './mailbox/agent-mail-contract'
import type {
  OrchestrationCompatibilityTerminalAuthority,
  RestoredOrchestrationAuthorityReceipt
} from './terminal-authority/orchestration-compatibility-authority'
import type { OrchestrationSshAttachments } from './terminal-authority/orchestration-ssh-attachments'
import type { retireOrchestrationAuthorityAbsentFromInventory } from './terminal-authority/runtime-restored-orchestration-authority-sweep'
import type { OrchestrationCallerVerifier } from './terminal-authority/verify-orchestration-compatibility-caller'
import type { AgentWorkers } from './workers/agent-workers-contract'
import type { OrchestrationCliTarget } from './workers/launch/orchestration-cli-command'

/** The orchestration database, its federation, and the authority of restored terminals. */
export type RuntimeOrchestration = {
  readonly orchestrationFederation: LazyRuntimeOrchestrationFederation
  readonly crewChanges: CrewChanges
  readonly crewDatabaseWatch: CrewDatabaseWatch
  /** Hook rows whose clocks moved with no row change (repeated waits); only crew reads note them. */
  readonly crewStatusFreshness: CrewChanges
  readonly orchestrationSshAttachments: OrchestrationSshAttachments
  readonly claudeAgentTeams: ClaudeAgentTeamsService
  readonly orchestrationDatabase: OrchestrationDatabase
  /** The database once something opened it; reading this never opens the file. */
  readonly openedDb: OrchestrationDb | null
  readonly orchestrationCallerVerifier: OrchestrationCallerVerifier

  agentOrchestrationDependencies(
    bound?: Partial<RuntimeAgentOrchestrationDependencies>
  ): RuntimeAgentOrchestrationDependencies
  /** This machine's own setting: it runs the worker, so it decides whether an agent may allow its prompts. */
  coordinatorApprovalsEnabled(): boolean
  /** Does nothing on a host without agent hooks. */
  retireHookAuthority: NonNullable<RuntimeInputs['retireAgentHookCompatibilityAuthority']>
  restoredAuthorityOf(ptyId: string): RestoredOrchestrationAuthorityReceipt | undefined
  forgetRestoredAuthority(ptyId: string): void
  retireAuthorityAbsentFromInventory(
    inventory: Parameters<typeof retireOrchestrationAuthorityAbsentFromInventory>[1]
  ): void
  orchestrationDbPath(): string
  /** Receipt-only access when the database already exists; starts no maintenance timers. */
  getExistingOrchestrationDbForReceipts(): OrchestrationDb | null
  getOrchestrationDb(): OrchestrationDb
  /** The database, opened only if it already exists. */
  getExistingOrchestrationDb(): OrchestrationDb | null
  /** For sync hooks that may create the database: writes now, or once its code has loaded. */
  withOrchestrationDb(write: (db: OrchestrationDb) => void): void
  getNestedWorkerMaxDepth(): number
  /** A worker started with a time budget, or the database opened: the nearest deadline is armed. */
  rearmWorkerTimeBudgets(): void
  resolveOrchestrationWorkerServer(selector: string): Promise<OrchestrationWorkerServer>
  /** Every server paired to this host; none in a runtime that can't dial servers. */
  listOrchestrationWorkerServers(): Promise<
    readonly {
      environmentId: string
      name: string
    }[]
  >
  callOrchestrationWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: OrchestrationEnvironmentCallOptions
  ): Promise<unknown>
  ensureOrchestrationFederationRelay(
    runId?: string,
    options?: {
      keepAwake?: boolean
    }
  ): void
  getOrchestrationDispatchAuthority(
    terminalHandle: string,
    context?: TerminalIdentityReadContext
  ): OrchestrationCompatibilityTerminalAuthority | null
  retirePtyAgentLaunchAuthority(ptyId: string, confirmedExit?: boolean): void
  getOrchestrationFleetAgentStatusSnapshot(
    context?: TerminalIdentityReadContext,
    rows?: AgentStatusIpcPayload[]
  ): readonly FleetAgentStatusEvidence[]
  getTerminalOrchestrationCliTarget(handle: string): OrchestrationCliTarget
}

export type RuntimeOrchestrationDeps = {
  mainSurfaces: MainSurfaces
  host: RuntimeHost

  records: Late<
    TerminalRecords,
    | 'captureTerminalPaneReader'
    | 'createTerminalIdentityReadContext'
    | 'getLeafKey'
    | 'getLivePtyForHandle'
    | 'getPaneKeyForTerminalHandle'
    | 'getTerminalHandleForPaneKey'
    | 'getTerminalProcessIncarnation'
    | 'getTerminalPtyIdForHandle'
    | 'getTerminalWorktreeIdForHandle'
    | 'hasLiveTerminalForPaneKey'
    | 'issueHandle'
    | 'issuePtyHandle'
    | 'leaves'
    | 'makeRuntimePaneKey'
    | 'paneOfPty'
    | 'ptyPaneKeys'
    | 'ptysById'
    | 'resolveLeafForHandle'
    | 'resolveLiveLeafForHandle'
    | 'terminalIdentity'
  >
  ptyHost: Late<PtyHost, 'daemonLaunchNotes'>
  agents: Late<
    PaneAgents,
    'getAgentStatusOrchestrationContextForPaneKey' | 'getAgentStatusTerminalHandleForPaneKey'
  >
  input: Late<TerminalInput, 'messageWaiters'>
  bots: Late<RuntimeBots, 'botItemDispatchHolds'>
  mail: Late<
    AgentMail,
    | 'ensureOrchestrationPeerMailRelay'
    | 'mailPointerRepointScheduler'
    | 'orchestrationMailboxDeliveryTarget'
    | 'restoredMailRedrive'
    | 'stopOrchestrationPeerMailRelay'
  >
  tabs: Late<SessionTabLists, 'refreshAgentSenderAssociations'>
  workers: Late<
    AgentWorkers,
    'disposeChatWorkerModelWaits' | 'releaseUsageLimitStalls' | 'workerTurnStopReportDeps'
  >
  usageLimits: Late<AgentUsageLimits, 'antigravityPaneMoves' | 'noteAutomaticSwitchPtyExited'>
  crew: Late<CrewActivity, 'bindOrchestrationReaders' | 'continueRestoredWorkerMail'>
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_ORCHESTRATION_API = [
  'allowOrchestrationDbConversion',
  'callOrchestrationWorkerServer',
  'coordinatorApprovalsEnabled',
  'crewChanges',
  'crewStatusFreshness',
  'ensureOrchestrationFederationRelay',
  'getExistingOrchestrationDb',
  'getExistingOrchestrationDbForReceipts',
  'getNestedWorkerMaxDepth',
  'getOrchestrationCompatibilityHostId',
  'getOrchestrationDb',
  'getOrchestrationDbForReceipts',
  'getOrchestrationDispatchAuthority',
  'getOrchestrationFleetAgentStatusSnapshot',
  'getTerminalOrchestrationCliTarget',
  'isOrchestrationEnvironmentPaired',
  'listOrchestrationWorkerServers',
  'maintainOrchestrationDbForQuit',
  'orchestrationSshAttachments',
  'rearmWorkerTimeBudgets',
  'resolveOrchestrationWorkerServer',
  'startupWorkerAuthority',
  'stopOrchestrationFederationRelay',
  'syncOrchestrationFederatedDispatch',
  'syncOrchestrationFederatedDispatchAfterCurrent',
  'verifyOrchestrationCompatibilityCaller',
  'withOrchestrationDb'
] as const
