import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimeTerminalAgentStatus } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import type { createRuntimeAgentProjections } from '../../construction/runtime-agent-projections'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { RuntimeAgentOrchestrationProjection } from '../../orchestration/crew/runtime-agent-orchestration-projection'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { Late } from '../../parts/late'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { RuntimePtyForegroundAgent } from '../../terminal/lifecycle/runtime-pty-foreground-agent'
import type { HeadlessScreens } from '../../terminal/output/headless-screens-contract'
import type { OpenCodeRunLifetimeStatus } from '../../terminal/output/opencode-run-lifetime-status'
import type { PtyOutputIngestion } from '../../terminal/output/pty-output-ingestion-contract'
import type { ReattachedAgentStatus } from '../../terminal/output/reattached-agent-status'
import type { TerminalOutput } from '../../terminal/output/terminal-output-contract'
import type { TerminalScreenIdle } from '../../terminal/output/terminal-screen-idle'
import type { PtyHookRows } from '../../terminal/query/pty-hook-rows'
import type { RuntimeTerminalAgentPresenceOptions } from '../../terminal/query/runtime-terminal-agent-presence'
import type {
  RuntimeTerminalAgentStatusOptions,
  RuntimeTerminalAgentStatusQuery,
  RuntimeTerminalAgentStatusSnapshot
} from '../../terminal/query/runtime-terminal-agent-status-query'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { WindowlessTerminalActivity } from '../../terminal/stop/windowless-terminal-activity'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { AntigravityMailGuard } from '../../terminal/wait/antigravity-mail-guard'
import type { LaunchedAgentForeground } from '../../terminal/wait/launched-agent-foreground-verdict'
import type { LaunchedAgentForegrounds } from '../../terminal/wait/launched-agent-foregrounds'
import type { RestoredAgentDialogs } from '../../terminal/wait/restored-agent-dialogs'
import type { TuiIdleEvidenceSource } from '../../terminal/wait/tui-idle-evidence-source'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type {
  HookRowSelectionOptions,
  selectFreshExplicitAgentStatus
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { AgentResume } from '../lifecycle/agent-resume-contract'
import type { PaneAgentStatuses } from './pane-agent-statuses'

/** Which agent runs in each pane and what it is doing. */
export type PaneAgents = {
  readonly tuiIdleEvidenceSource: TuiIdleEvidenceSource
  readonly agentProjections: ReturnType<typeof createRuntimeAgentProjections>
  readonly agentOrchestrationProjection: RuntimeAgentOrchestrationProjection
  readonly openCodeRunLifetime: OpenCodeRunLifetimeStatus
  readonly terminalAgentStatus: RuntimeTerminalAgentStatusQuery
  readonly ptyForegroundAgent: RuntimePtyForegroundAgent
  readonly paneAgentStatuses: PaneAgentStatuses
  readonly screenIdle: TerminalScreenIdle
  readonly reattachedAgentStatus: ReattachedAgentStatus
  readonly ptyHookRows: PtyHookRows
  readonly antigravityMailGuard: AntigravityMailGuard
  readonly restoredAgentDialogs: RestoredAgentDialogs
  readonly terminalActivity: WindowlessTerminalActivity
  readonly launchedAgentForegrounds: LaunchedAgentForegrounds
  readonly getAgentStatusTerminalHandleForPaneKey: (paneKey: string) => string | undefined
  readonly agentTransitions: AgentTransitionDetector

  /** Rank launch authority first, then foreground evidence for agents Orca did not launch. */
  getPaneTerminalAgent(ptyId: string | null | undefined): TerminalAgent | null
  getPaneAgentForTuiIdle(ptyId: string | null | undefined): TuiAgent | null
  readPaneAgentIdentity: PaneAgentStatuses['readIdentity']
  /** `getAgentStatusSnapshotFn`'s rows for these panes only, without copying every pane's. */
  readAgentStatusOfPanes(paneKeys: readonly string[]): AgentStatusIpcPayload[]
  getAgentRowsForProviderSession(
    agent: string,
    session: AgentProviderSessionMetadata
  ): AgentStatusIpcPayload[]
  /** Includes resume-identity-only provider rows. */
  getAgentProviderSessionRows(tabId?: string): AgentStatusIpcPayload[]
  getAgentStatusRowsForPane(paneKey: string): AgentStatusIpcPayload[]
  readPtyAgentStatusRow(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord
  ): AgentStatusIpcPayload | undefined
  claimIdleShellPromptForPty(ptyId: string): Promise<boolean>
  getTerminalAgentStatus(
    handle: string,
    options?: RuntimeTerminalAgentStatusOptions
  ): Promise<RuntimeTerminalAgentStatus>
  getTerminalAgentStatusPtyId(handle: string): string
  getTerminalAgentStatusSnapshot(
    handle: string,
    expectedPtyId: string,
    waitTextOverride?: string
  ): RuntimeTerminalAgentStatusSnapshot
  shouldDelayPtyBackedMobileSnapshotForForegroundAgent(
    pty: RuntimePtyWorktreeRecord,
    title: string
  ): boolean
  getFreshExplicitAgentStatusForHandle(
    handle: string,
    ptyId: string
  ): ReturnType<typeof selectFreshExplicitAgentStatus>
  getFreshExplicitAgentStatusForPty(
    handle: string,
    ptyId: string,
    options?: HookRowSelectionOptions
  ): {
    status: NonNullable<RuntimeTerminalAgentStatus['status']>
    updatedAt: number
    stateStartedAt: number
    mainAgentWorkingStartedAt: number | null
    mainAgentRestedAt: number | null
  } | null
  getPtyAgent(ptyId: string): TerminalAgent | null
  readLaunchedAgentForeground: LaunchedAgentForegrounds['readLaunchedAgentForeground']
  readCommandMarkForeground(ptyId: string, agent: TuiAgent): Promise<LaunchedAgentForeground>
  launchedAgentHostProvesAgent(ptyId: string): boolean
  launchedAgentHostProvesShellAlone(ptyId: string): boolean
  hookReportsTurns(ptyId: string): boolean
  /** The main agent's turn by its fresh hook row, unless a real idle title came later, else by its title. */
  getRunningAgentTurnStart(ptyId: string): number | null
  getAgentStatusOrchestrationContextForPaneKey(
    paneKey: string
  ): AgentStatusOrchestrationContext | undefined
  setPtyManagementTitleFromObservedTitle(
    pty: RuntimePtyWorktreeRecord,
    title: string | null | undefined,
    observedAt: number
  ): void
  checkTerminalAgentPresence(
    handle: string,
    exitedSince: number
  ): Promise<'live' | 'unverifiable' | 'exited' | null>
  isTerminalRunningAgent(
    handle: string,
    options?: RuntimeTerminalAgentPresenceOptions
  ): Promise<boolean>
  onAgentStatusRowChanged(paneKey: string): void
}

export type PaneAgentsDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  output: TerminalOutput
  screens: HeadlessScreens

  input: Late<
    TerminalInput,
    | 'agentPromptLifecycles'
    | 'hasUnexpectedLaunchComposerText'
    | 'readCurrentTerminalWaitScreen'
    | 'readScreenClearingBlockedTailForPty'
    | 'releaseScreenIdle'
    | 'terminalInputHolds'
    | 'waitBlockedChecks'
  >
  mail: Late<
    AgentMail,
    | 'isAgentSettledForDelivery'
    | 'mailForeground'
    | 'mailboxTerminals'
    | 'orchestrationMailboxDeliveryTarget'
    | 'orchestrationMailboxPointerDelivery'
  >
  tabs: Late<
    SessionTabLists,
    | 'agentStatusHeartbeat'
    | 'mobileSessionTabListeners'
    | 'mobileSessionTabsByWorktree'
    | 'touchMobileSessionSnapshotsForPty'
  >
  resume: Late<AgentResume, 'sleptAgents'>
  workers: Late<AgentWorkers, 'recheckHookAgentPresenceForPty'>
  ingestion: Late<PtyOutputIngestion, 'applyTrackedPtyTitle'>
  restarts: Late<PaneRestarts, 'withChatAgentFacts'>
}

/** What the runtime service offers its callers from here. */
export const PANE_AGENTS_API = [
  'agentTransitions',
  'applyAgentPaneActivity',
  'checkTerminalAgentPresence',
  'claimStartupDialogChoice',
  'confirmTerminalShellAlone',
  'forgetTerminalAgentExit',
  'getAgentProviderSessionRows',
  'getAgentRowsForProviderSession',
  'getAgentStatusForHandle',
  'getAgentStatusOrchestrationContextForPaneKey',
  'getAgentStatusRowsForPane',
  'getAgentStatusTerminalHandleForPaneKey',
  'getPaneTerminalAgent',
  'getTerminalAgentStatus',
  'identifyLiveTerminalAgent',
  'isTerminalRunningAgent',
  'launchedAgentHostProvesAgent',
  'launchedAgentHostProvesShellAlone',
  'launchedAgentTerminalIdentity',
  'readAgentStatusOfPanes',
  'readCommandMarkForeground',
  'readLaunchedAgentForeground',
  'restoreReattachedAgentStatus'
] as const
