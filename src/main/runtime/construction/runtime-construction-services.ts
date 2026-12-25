import type { NativeChatLaunchDraftOwner } from '../agent-session/launch/native-chat-launch-draft-owner'
import type { AutomationsChangedPayload } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { TabListRef } from '../../bots/team-share/teammate-rules'
import type { selectFreshExplicitAgentStatus } from '../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalIdentityReadContext as IdentityRead } from '../terminal/query/terminal-identity-read-context'
import type * as Calls from './runtime-host-service-calls'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeHeadlessTerminal,
  RuntimeLeafRecord
} from '../terminal/records/runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalAgent } from '../../../shared/agent-status/identity/terminal-agent'
import type { AgentStatus } from '../../../shared/agent-status/title/agent-title-core'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalScreens } from '../terminal/output/terminal-screens'
import type * as Handles from '../terminal/identity/terminal-handle-records'
import type { TerminalWaiter } from '../terminal/wait/terminal-waiter'
import type { OrchestrationCompatibilityTerminalAuthority as Authority } from '../orchestration/terminal-authority/orchestration-compatibility-authority'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { WorkerTerminalResourceRow } from '../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type {
  RuntimeTerminalShow,
  RuntimeTerminalListResult,
  RuntimeTerminalSummary
} from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { readOrchestrationFleetAgentStatusSnapshot } from '../orchestration/addressing/orchestration-fleet-agent-status-snapshot'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { ProcessedAgentStatusChunk } from '../../../shared/agent-status/transport/agent-status-osc'
import type { RuntimeTerminalAgentPresenceOptions } from '../terminal/query/runtime-terminal-agent-presence'
import type { OrchestrationCliTarget } from '../orchestration/workers/launch/orchestration-cli-command'
import type { OrchestrationMailboxTerminals } from '../orchestration/mailbox/routing/mailbox-terminal-identity'
import type { OrchestrationMailboxPointerSubmitTarget } from '../orchestration/mailbox/terminal-pointer/mailbox-pointer-submit'
import type { OrchestrationPointerPty } from '../orchestration/mailbox/terminal-pointer/mailbox-pointer-delivery-contract'
import type { StructuredPointerTarget } from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type * as PtyControllerContract from '../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimeClientEventBus } from '../client/events/runtime-client-event-bus'
import type { PtyPane, PtyPaneSource } from '../terminal/surface/pty-pane-query'
import type { TrackedTerminalTitles } from '../terminal/output/tracked-terminal-titles'
import type { WaitBlockedChecks } from '../terminal/wait/wait-blocked-checks'
import type { TerminalSideEffects } from '../terminal/output/terminal-side-effects'
import type { AgentPromptLifecycles } from '../terminal/input/agent-prompt-lifecycles'
import type { ShellCommandMarks } from '../terminal/output/shell-command-marks'
import type { HeadlessTerminalRetention } from '../terminal/output/headless-terminal-retention'
import type { HeadlessTerminalModels } from '../terminal/output/headless-terminal-models'
import type { HeadlessTerminalReplacement } from '../terminal/output/headless-terminal-replacement'
import type { HeadlessTerminalLiveOutput } from '../terminal/output/headless-terminal-live-output'
import type { ReattachedAgentStatus } from '../terminal/output/reattached-agent-status'
import type { PtyPaneKeys } from '../terminal/identity/pty-pane-keys'
import type { RestoredAgentDialogs } from '../terminal/wait/restored-agent-dialogs'
import type { TerminalInputHolds } from '../terminal/wait/terminal-input-holds'
import type { TuiIdleHookTurns } from '../terminal/wait/tui-idle-hook-turns'
import type { LeafPtyAbsence } from '../terminal/input/leaf-pty-absence'
import type { AgentPromptRequestCorrelation } from '../terminal/input/agent-prompt-request-correlation'
import type { LaunchedAgentForegrounds } from '../terminal/wait/launched-agent-foregrounds'
import type { AgentSenderFrames } from '../session-tabs/publication/agent-sender-frames'
import type { StructuredSessionStartup } from '../session-tabs/chat/structured-session-startup'
import type { SessionTabsPublication } from '../session-tabs/publication/session-tabs-publication'

export abstract class RuntimeConstructionServices {
  protected abstract readonly getAgentStatusSnapshotForPaneFn:
    | ((paneKey: string) => AgentStatusIpcPayload[])
    | null

  protected abstract readonly publicPaneStatusFn?: (
    paneKey: string,
    terminalHandle?: string | null
  ) => AgentStatusIpcPayload[]

  abstract readonly getAgentStatusSnapshotFn: (() => AgentStatusIpcPayload[]) | null

  protected abstract getFreshExplicitAgentStatusForHandle(
    handle: string,
    ptyId: string
  ): ReturnType<typeof selectFreshExplicitAgentStatus>

  abstract getOrchestrationDb(): OrchestrationDb
  abstract getExistingOrchestrationDb(): OrchestrationDb | null
  abstract getExistingOrchestrationDbForReceipts(): OrchestrationDb | null
  abstract withOrchestrationDb(write: (db: OrchestrationDb) => void): void
  abstract notifyWorktreesChanged(repoId: string, options?: { invalidateGitScans?: boolean }): void
  protected abstract notifyReposChanged(): void
  abstract notifyAutomationsChanged(payload: AutomationsChangedPayload): void
  /** A serve or orcad host (session-window-graph.ts), whose signed-out copy names it. */
  abstract servesWithoutWindow: () => boolean
  protected abstract isPtyKnownExited(ptyId: string): boolean
  protected abstract onPtyStopSettled(ptyId: string, stopped: boolean): void
  protected abstract onAgentStatusRowChanged(paneKey: string): void

  abstract getPtyLivenessVerdict(
    ...args: Calls.GetPtyLivenessVerdictArgs
  ): Calls.GetPtyLivenessVerdictResult
  abstract stopTerminalsForWorktree(
    ...args: Calls.StopTerminalsForWorktreeArgs
  ): Calls.StopTerminalsForWorktreeResult
  abstract stopTerminalsForProject(
    ...args: Calls.StopTerminalsForProjectArgs
  ): Calls.StopTerminalsForProjectResult
  abstract resolveOrchestrationWorkerServer(
    ...args: Calls.ResolveOrchestrationWorkerServerArgs
  ): Calls.ResolveOrchestrationWorkerServerResult
  abstract listOrchestrationWorkerServers(): Promise<
    readonly { environmentId: string; name: string }[]
  >
  abstract callOrchestrationWorkerServer(
    ...args: Calls.CallOrchestrationWorkerServerArgs
  ): Calls.CallOrchestrationWorkerServerResult
  abstract syncOrchestrationFederatedDispatch(
    ...args: Calls.SyncOrchestrationFederatedDispatchArgs
  ): Calls.SyncOrchestrationFederatedDispatchResult
  abstract retireStructuredAgentSessionTabFromSnapshot(sessionId: string): boolean
  abstract forgetStructuredSessionMail(sessionId: string): void
  abstract sleptAgentHandleForPane(paneKey: string | null | undefined): string | null
  abstract getLocalProvider(): IPtyProvider | null
  abstract removeWorktreeMetadataAndHistory(
    ...args: Calls.RemoveWorktreeMetadataAndHistoryArgs
  ): Calls.RemoveWorktreeMetadataAndHistoryResult
  protected abstract workspaceSessionWorktreeHasRuntimeOwnedPtyCandidate(
    ...args: Calls.WorkspaceSessionWorktreeHasRuntimeOwnedPtyCandidateArgs
  ): Calls.WorkspaceSessionWorktreeHasRuntimeOwnedPtyCandidateResult
  protected abstract collectRecentExpiredSshLeaseTabIdsByWorktree(): Calls.CollectRecentExpiredSshLeaseTabIdsByWorktreeResult
  abstract resolveTerminalWorkspaceLaunchScope(
    ...args: Calls.ResolveTerminalWorkspaceLaunchScopeArgs
  ): Calls.ResolveTerminalWorkspaceLaunchScopeResult

  abstract touchSessionTabList(
    list: TabListRef,
    options?: { immediate?: boolean; statusPaneKeys?: readonly string[]; terminalOnly?: boolean }
  ): void
  protected abstract readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  protected abstract releaseScreenIdle(ptyId: string, inFront: TerminalAgent | null): void
  protected abstract repointPendingMessagesForHandle(handle: string): void

  protected abstract repointRestoredMessagesForHandle(handle: string): void
  protected abstract getPtyWriteHostPlatform(ptyId: string): NodeJS.Platform
  protected abstract getPtyAgent(ptyId: string): TerminalAgent | null
  protected abstract getAdoptedPtyExplicitIdleStatus(
    pty: RuntimePtyWorktreeRecord
  ): AgentStatus | null
  protected abstract readonly terminalScreens: TerminalScreens
  protected abstract readCaughtUpComposerTypedText(ptyId: string): string | null
  protected abstract readScreenClearingBlockedTailForPty(ptyId: string, tail: string): string | null
  protected abstract isAgentSettledForDelivery(ptyId: string): boolean
  abstract getPtyOutputSequence(ptyId: string): number
  protected abstract readonly launchedAgentForegrounds: LaunchedAgentForegrounds
  protected abstract headlessTerminals: Map<string, RuntimeHeadlessTerminal>
  protected abstract getLeafKey(tabId: string, leafId: string): string
  /** Sole reader of a PTY record's tab/pane copies. */
  protected abstract captureTerminalPaneReader(): (pty: PtyPaneSource) => PtyPane
  protected abstract paneOfPty(pty: PtyPaneSource | null | undefined): PtyPane
  protected abstract getLivePtyForHandle(
    handle: string,
    context?: IdentityRead
  ): Handles.TerminalHandlePty | null
  protected abstract getLiveLeafForHandle(handle: string): Handles.TerminalHandleLeaf
  protected abstract getTerminalPtyForHandle(handle: string): { pty: RuntimePtyWorktreeRecord }
  abstract getTerminalPtyIdForHandle(handle: string): string | null
  protected abstract getExitWaitPtyForHandle(handle: string): { pty: RuntimePtyWorktreeRecord }
  protected abstract getRetainedHandlePty(handle: string): RuntimePtyWorktreeRecord | undefined
  protected abstract readonly mailboxTerminals: OrchestrationMailboxTerminals
  protected abstract hasMailboxTerminalHandle(handle: string): boolean
  protected abstract startTuiIdleVisibleReadProbe(
    waiter: TerminalWaiter,
    waiterTimeoutMs: number,
    agent: TuiAgent | null
  ): void
  protected abstract readonly headlessRetention: HeadlessTerminalRetention
  protected abstract readonly headlessModels: HeadlessTerminalModels
  protected abstract readonly headlessReplacement: HeadlessTerminalReplacement
  protected abstract readonly headlessLiveOutput: HeadlessTerminalLiveOutput
  protected abstract readonly reattachedAgentStatus: ReattachedAgentStatus
  protected abstract readonly ptyPaneKeys: PtyPaneKeys
  protected abstract readonly restoredAgentDialogs: RestoredAgentDialogs
  protected abstract readonly terminalInputHolds: TerminalInputHolds
  protected abstract readonly tuiIdleHookTurns: TuiIdleHookTurns
  protected abstract readonly leafPtyAbsence: LeafPtyAbsence
  protected abstract readonly agentPromptCorrelation: AgentPromptRequestCorrelation
  protected abstract readonly terminalTitles: TrackedTerminalTitles
  protected abstract readonly shellCommandMarks: ShellCommandMarks
  protected abstract readonly waitBlockedChecks: WaitBlockedChecks
  protected abstract readonly terminalSideEffects: TerminalSideEffects
  protected abstract readonly agentPromptLifecycles: AgentPromptLifecycles
  protected abstract makeDecorativeTitleGateKey(rawTitle: string, normalizedTitle: string): string
  protected abstract readonly nativeChatLaunchDraftOwner: NativeChatLaunchDraftOwner
  protected abstract readonly sessionTabsPublication: SessionTabsPublication
  protected abstract readonly agentSenderFrames: AgentSenderFrames
  protected abstract readonly structuredSessionStartup: StructuredSessionStartup
  abstract refreshAgentSenderAssociations(): Promise<void>
  protected abstract emitClientEvent: RuntimeClientEventBus['emit']
  protected abstract getOrchestrationDbIfAvailable(): OrchestrationDb | null
  abstract showTerminal(handle: string): Promise<RuntimeTerminalShow>
  protected abstract issueHandle(leaf: RuntimeLeafRecord, context?: IdentityRead): string
  protected abstract issuePtyHandle(pty: RuntimePtyWorktreeRecord, context?: IdentityRead): string
  protected abstract makeRuntimePaneKey(
    leaf: Pick<RuntimeSyncedLeaf, 'tabId' | 'leafId' | 'paneRuntimeId'>
  ): string
  abstract getTerminalWorktreeIdForHandle(handle: string, context?: IdentityRead): string | null
  abstract getTerminalHandleForPaneKey(paneKey: string, context?: IdentityRead): string | null
  protected abstract getPaneKeyForTerminalHandle(
    handle: string,
    context?: IdentityRead
  ): string | null
  abstract getOrchestrationDispatchAuthority(handle: string, ctx?: IdentityRead): Authority | null
  abstract getOrchestrationFleetAgentStatusSnapshot(
    context?: IdentityRead,
    rows?: AgentStatusIpcPayload[]
  ): ReturnType<typeof readOrchestrationFleetAgentStatusSnapshot>
  protected abstract getValidatedExplicitWorktreeIdSelector(
    selector: string | undefined
  ): string | null
  abstract getExplicitSessionWorktreeIdSelector(selector: string | undefined): string | null
  protected abstract captureBudgetTerminal(terminal: RuntimeTerminalSummary): RuntimeTerminalSummary
  protected abstract buildTerminalSummary(
    leaf: RuntimeLeafRecord,
    worktreesById: Map<string, ResolvedWorktree>,
    provenLivePtyIds?: ReadonlySet<string> | null
  ): RuntimeTerminalSummary
  protected abstract buildPtyTerminalSummary(
    pty: RuntimePtyWorktreeRecord,
    worktreesById: Map<string, ResolvedWorktree>
  ): RuntimeTerminalSummary
  abstract listTerminals(
    worktreeSelector?: string,
    limit?: number,
    opts?: { includeVisualLayouts?: boolean }
  ): Promise<RuntimeTerminalListResult>
  protected abstract getTerminalTopologyRevision(worktreeId: string): number
  protected abstract tryGetExecutionHostIdForWorktree(worktreeId: string): ExecutionHostId | null
  protected abstract touchMobileSessionSnapshotsForPty(
    ptyId: string,
    options?: {
      immediate?: boolean
    }
  ): void
  protected abstract wslDistroByPtyId: Map<string, string>
  protected abstract emitTerminalAgentStatusEvents(
    ptyId: string,
    chunk: Pick<ProcessedAgentStatusChunk, 'payloads'> & Partial<ProcessedAgentStatusChunk>,
    provenance?: {
      origin: 'process'
      yieldsToHookSince: number
    }
  ): void
  protected abstract getPrimaryLeafForPty(ptyId: string): RuntimeLeafRecord | null
  abstract isTerminalRunningAgent(
    handle: string,
    options?: RuntimeTerminalAgentPresenceOptions
  ): Promise<boolean>
  abstract getTerminalProcessIncarnation(handle: string, context?: IdentityRead): string | null
  protected abstract checkDeliverySettledAndArmRecheck(
    ptyId: string,
    reservedByMailbox?: ReadonlyMap<string, ReadonlySet<string> | undefined>,
    deliveryTakesOver?: boolean
  ): boolean | 'stopping'
  protected abstract retireTerminalTurnStop(ptyId: string): void
  abstract getTerminalOrchestrationCliTarget(handle: string): OrchestrationCliTarget
  protected abstract resolveOrchestrationPointerSubmitTarget(
    ptyId: string
  ): OrchestrationMailboxPointerSubmitTarget | null
  abstract deliverPendingMessagesForHandle(handle: string, reserved?: ReadonlySet<string>): void
  protected abstract orchestrationPointerPty(): OrchestrationPointerPty
  protected abstract resolveStructuredMailboxTarget(
    mailboxHandle: string
  ): StructuredPointerTarget | null
  abstract getTerminalPaneKey(handle: string, context?: IdentityRead): string | null
  abstract isWorkerAgentInTurn(
    resource: Pick<WorkerTerminalResourceRow, 'pane_key' | 'terminal_handle'>
  ): boolean
  abstract isSetupTerminalRunning(handle: string): boolean
  protected abstract getWorkspaceSessionForWorktree(id: string): WorkspaceSessionState | null
  protected abstract getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  abstract notifyMessageArrived(handle: string, type?: string, escalationId?: string): void
  protected abstract resolveWorkspaceSelector(...args: Calls.SelectorArgs): Calls.SelectorResult
  protected abstract isFrozenForQuit(): boolean
  protected abstract refreshPtyWorktreeRecordsWithControllerInventory(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number,
    connectionId?: string | null,
    retryStale?: boolean,
    inventoryOptions?: PtyControllerContract.PtyInventoryRefreshOptions
  ): Promise<PtyControllerContract.PtyControllerInventory | null>
}
