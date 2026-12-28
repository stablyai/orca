import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersonWorkspaceRef } from '#shared/workspace/identity/person-workspace-key'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { WindowTarget } from '../../window-ownership/window-target'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { Late } from '../../parts/late'
import type { SleptLeafHandles } from '../../session-graph/slept-leaf-handles'
import type { StructuredChatHost } from '../../session-tabs/chat/structured-chat-host-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { TerminalSurfaceIdentity } from '../../workspaces/persisted-surfaces/terminal-surface-identity'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { ProviderTerminalHandles } from '../identity/provider-terminal-handles'
import type { PtyPaneKeys } from '../identity/pty-pane-keys'
import type { TerminalHandleRecord } from '../identity/terminal-handle-records'
import type { TerminalHandleRetirement } from '../identity/terminal-handle-retirement'
import type { TerminalHandles } from '../identity/terminal-handles'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import type { LeafPtyAbsence } from '../input/leaf-pty-absence'
import type { TerminalInput } from '../input/terminal-input-contract'
import type { TerminalResumeScopes } from '../input/terminal-resume-scopes'
import type { PtyExitFacts } from '../lifecycle/pty-exit-facts'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { PtyLifecycleGenerations } from '../lifecycle/pty-lifecycle-generations'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import type { TerminalCwdTracker } from '../output/terminal-cwd-tracker'
import type { TerminalLineCursors } from '../output/terminal-line-cursors'
import type { TerminalOutput } from '../output/terminal-output-contract'
import type { TrackedTerminalTitles } from '../output/tracked-terminal-titles'
import type {
  TerminalIdentityRawInputs,
  TerminalIdentityReadContext
} from '../query/terminal-identity-read-context'
import type { TerminalListHostScope } from '../query/terminal-list-host-scope'
import type { TerminalQueries } from '../query/terminal-queries-contract'
import type { TerminalIntentionalStops } from '../stop/terminal-intentional-stops'
import type { PaneStartFacts } from '../surface/pane-start-facts'
import type { PtyPane, PtyPaneOf, PtyPaneSource } from '../surface/pty-pane-query'
import type { RemotePaneHandleResolution } from '../surface/remote-pane-handles'
import type { TerminalPaneWaits } from '../view/terminal-pane-waits'
import type { RuntimeTerminalWaiterRegistry } from '../wait/terminal-waiter-registry'
import type { RuntimeLeafRecord, RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'

/** The PTY, leaf and tab records, and the handles that name them. */
export type TerminalRecords = {
  readonly terminalHostScope: TerminalListHostScope
  /** An existing collaborator shared by two parts takes this Map itself. Read it; do not write it elsewhere. */
  readonly topologyRevisionByRepo: Map<string, number>
  readonly intentionalPtyStops: TerminalIntentionalStops
  readonly terminalRunFacts: TerminalRunFactsRegister
  /** The incremental graph install patches this Map in place. Read it; do not write it elsewhere. */
  readonly leavesByPtyId: Map<string, readonly RuntimeLeafRecord[]>
  /** An existing collaborator shared by two parts takes this Map itself. Read it; do not write it elsewhere. */
  readonly detachedPreAllocatedLeaves: Map<string, RuntimeLeafRecord>
  readonly terminalWaiters: RuntimeTerminalWaiterRegistry
  readonly terminalIdentity: TerminalIdentitySource
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly handles: ReadonlyMap<string, Readonly<TerminalHandleRecord>>
  readonly handleByLeafKey: ReadonlyMap<string, string>
  readonly handleByPtyId: ReadonlyMap<string, string>
  readonly handleByPtyIncarnation: ReadonlyMap<
    string,
    Readonly<{
      handle: string
      incarnationId: string | null
      leafKey: string
    }>
  >
  readonly paneStarts: PaneStartFacts
  readonly ptyGenerations: PtyLifecycleGenerations
  readonly terminalLineCursors: TerminalLineCursors
  readonly terminalHandleRetirement: TerminalHandleRetirement
  readonly terminalHandles: TerminalHandles
  readonly providerTerminalHandles: ProviderTerminalHandles
  readonly leaves: ReadonlyMap<string, RuntimeLeafRecord>
  readonly tabs: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>
  readonly graphSequence: number
  readonly terminalCwds: TerminalCwdTracker
  readonly terminalSurfaceIdentity: TerminalSurfaceIdentity
  readonly sleptLeafHandles: SleptLeafHandles
  readonly terminalTitles: TrackedTerminalTitles
  readonly ptyPaneKeys: PtyPaneKeys
  readonly ptyExitFacts: PtyExitFacts
  readonly leafPtyAbsence: LeafPtyAbsence
  readonly terminalResumeScopes: TerminalResumeScopes
  readonly paneWaits: TerminalPaneWaits

  getLeafKey(tabId: string, leafId: string): string
  replaceLeafIndex(next: Map<string, readonly RuntimeLeafRecord[]>): void
  clearLeafIndex(): void
  /** The live terminals `viewer` sees (`ptysVisibleTo`): an owner-facing reader's view of the registry, by id. */
  ptysVisibleTo(viewer: TabPerson): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  /** Whether a terminal is the owner's, by its record or else its minted id (`isOwnerPty`). */
  isOwnerPtyId(ptyId: string): boolean
  /** Whether a terminal is known to be a teammate's own (`isTeammatePty`). */
  isTeammatePtyId(ptyId: string): boolean
  teammateOfTerminalHandle(handle: string): PersonWorkspaceRef | null
  issueHandle(leaf: RuntimeLeafRecord, context?: TerminalIdentityReadContext): string
  issuePtyHandle(pty: RuntimePtyWorktreeRecord, context?: TerminalIdentityReadContext): string
  getExistingTerminalHandlesForPtyId(ptyId: string): string[]
  spawnCommandOf(ptyId: string): string | undefined
  forgetSpawnCommand(ptyId: string): void
  /** The workspace whose tabs a target is: itself, or the one a terminal is filed under. */
  tabWorkspaceOf(of: WindowTarget): string
  rememberDetachedPreAllocatedLeaves(): void
  paneOfPty(pty: PtyPaneSource | null | undefined): PtyPane
  captureTerminalPaneReader(): PtyPaneOf
  /** Whether a running process holds this pane now: such a pane is attached to, never launched into. */
  hasLiveTerminalForPaneKey(paneKey: string, context?: TerminalIdentityReadContext): boolean
  getLivePtyIdForPaneKey(paneKey: string, context?: TerminalIdentityReadContext): string | null
  /** Arm Command Code from the spawn command; chunks arriving earlier fall back to banner detection. */
  noteTerminalSpawnCommand(ptyId: string, command: string | null | undefined): void
  createPreAllocatedTerminalHandle(): string
  registerPreAllocatedHandleForPty(ptyId: string, handle: string): void
  getTerminalHandlesForPtyId(ptyId: string): string[]
  resolveLeafForHandle(handle: string): {
    ptyId: string | null
  } | null
  resolveLiveLeafForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): {
    ptyId: string | null
  } | null
  resolveRemotePaneTerminalHandle(ptyId: string): RemotePaneHandleResolution
  getTerminalProcessIncarnation(
    handle: string,
    context?: TerminalIdentityReadContext
  ): string | null
  /** Status cleanup also owns runtime-admitted legacy OSC rows; orchestration authority does not. */
  collectAgentStatusPaneKeysForPty(ptyId: string): Set<string>
  getTerminalPaneKey(handle: string, context?: TerminalIdentityReadContext): string | null
  getLiveTerminalPaneKey(handle: string, context?: TerminalIdentityReadContext): string | null
  getTerminalWorktreeIdForPaneKey(paneKey: string): string | null
  getTerminalTopologyRevision(worktreeId: string): number
  /** A pane main owns is no proof its terminal runs: its record decides. */
  mainDecidesLiveness(worktreeId: string): boolean
  /** An inventory's connection verdict; main's panes that bind the terminal re-compose. */
  setPtyConnected(pty: RuntimePtyWorktreeRecord, connected: boolean): void
  /** Moves agent status keyed by a re-homed terminal's exported pane key to the pane it is in. */
  followExportedPaneKeys(): void
  makeRuntimePaneKey(leaf: Pick<RuntimeSyncedLeaf, 'tabId' | 'leafId' | 'paneRuntimeId'>): string
  leafExistsForPty(ptyId: string): boolean
  rebuildLeafPtyIndex(): void
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  getPrimaryLeafForPty(ptyId: string): RuntimeLeafRecord | null
  getPtyRecordForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): RuntimePtyWorktreeRecord | null
  getPaneKeyForTerminalHandle(handle: string, context?: TerminalIdentityReadContext): string | null
  getTerminalWorktreeIdForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): string | null
  nextTitleObservationSequence(): number
  createTerminalIdentityRawInputs(): TerminalIdentityRawInputs
  createTerminalIdentityReadContext(inputs?: TerminalIdentityRawInputs): TerminalIdentityReadContext
  /** The terminal's manual name: its saved tab's, or the rename's while no saved tab holds it. */
  getPtyManualTitle(pty: RuntimePtyWorktreeRecord): string | null
  getLiveLeafForHandle(handle: string): {
    record: TerminalHandleRecord
    leaf: RuntimeLeafRecord
  }
  getTerminalPtyForHandle(handle: string): {
    pty: RuntimePtyWorktreeRecord
  }
  /** The PTY a runtime or window-pane handle names; a reloading graph is unknown, not gone, so it throws. */
  getTerminalPtyIdForHandle(handle: string): string | null
  /** A pane-issued handle outlives the graph (a reload) while its PTY keeps the incarnation it was issued for. */
  getRetainedHandlePty(handle: string): RuntimePtyWorktreeRecord | undefined
  /** An exit wait may name a closed pane's process: the owner's record answers until it is pruned or replaced. */
  getExitWaitPtyForHandle(handle: string): {
    pty: RuntimePtyWorktreeRecord
  }
  getLivePtyForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): {
    record: TerminalHandleRecord
    pty: RuntimePtyWorktreeRecord
  } | null
  assertLiveTerminalHandleTargetsPty(handle: string, expectedPtyId: string): void
  getTerminalHandleForPaneKey(paneKey: string, context?: TerminalIdentityReadContext): string | null
}

export type TerminalRecordsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration

  ptyHost: Late<PtyHost, 'getPtyLivenessVerdict' | 'ptyController' | 'wslDistroOf'>
  sessions: Late<
    SavedSessions,
    | 'findExecutionHostId'
    | 'findSessionHostId'
    | 'getOwnWorkspaceSessionForWorktree'
    | 'getWorkspaceSessionForWorktree'
  >
  output: Late<TerminalOutput, 'titleTrackers'>
  input: Late<TerminalInput, 'handlePtyId'>
  mail: Late<AgentMail, 'deliverPendingMessagesForPty'>
  layout: Late<WorkspaceLayouts, 'markPaneLiveTitlesDirty'>
  tabs: Late<SessionTabLists, 'mainSurfaces'>
  queries: Late<TerminalQueries, 'resolveTerminalPane'>
  chatHost: Late<StructuredChatHost, 'ensureStructuredAgentSessionHost'>
  resume: Late<AgentResume, 'sleepingMailRecord' | 'sleptAgents'>
  workers: Late<AgentWorkers, 'onPtyStopSettled'>
  registry: Late<PtyRegistry, 'ensurePtyRecord' | 'onPtyConnectedLive'>
}

/** What the runtime service offers its callers from here. */
export const TERMINAL_RECORDS_API = [
  'continueSavedPaneLineCursors',
  'createPreAllocatedTerminalHandle',
  'createTerminalIdentityRawInputs',
  'createTerminalIdentityReadContext',
  'getLivePtyIdForPaneKey',
  'getLiveTerminalPaneKey',
  'getSpawnHostTerminalUsage',
  'getTerminalHandleForPaneKey',
  'getTerminalPaneKey',
  'getTerminalProcessIncarnation',
  'getTerminalPtyIdForHandle',
  'getTerminalWorktreeIdForHandle',
  'getTerminalWorktreeIdForPaneKey',
  'handles',
  'hasLiveTerminalForPaneKey',
  'intentionalPtyStops',
  'isOwnerPtyId',
  'isTerminalLaunchStarting',
  'noteTerminalSpawnCommand',
  'noteTerminalSpawnCommit',
  'paneWaits',
  'preAllocateHandleForPty',
  'ptyOfStatusPane',
  'ptyRecordOf',
  'ptysVisibleTo',
  'registerPreAllocatedHandleForPty',
  'resolveLeafForHandle',
  'resolveLiveLeafForHandle',
  'resolveTerminalHandleByProcessIncarnation',
  'resolveTerminalIdentity',
  'startReattachedOutputClock',
  'teammateOfTerminalHandle',
  'terminalRunFacts',
  'vouchSpawnedTerminal',
  'watchPtyChanges'
] as const
