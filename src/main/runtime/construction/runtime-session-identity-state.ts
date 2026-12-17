import type { TerminalIdentitySource } from '../terminal/identity/terminal-identity-source'
import type * as savedChatOpen from '../agent-session/records/local-agent-session-record-store-startup-open'
import type { MainSessionTabRows } from '../session-tabs/layout/main-session-tab-rows'
import type * as SessionState from './runtime-session-state-types'
import { randomUUID } from 'node:crypto'
import type { RuntimeStore } from './runtime-store-contract'
import type { RuntimeClientSettingsController } from '../client/settings/runtime-client-settings'
import type { RuntimeAutomationController } from '../integrations/automations/runtime-automation-controller'
import { RuntimeArtifactController } from '../artifacts/runtime-artifact-controller'
import type { OrchestrationEnvironmentTransport } from '../orchestration/federation/environment-transport'
import type { LazyRuntimeOrchestrationFederation } from '../orchestration/federation/lazy-runtime-orchestration-federation'
import type {
  RuntimeGraphStatus,
  RuntimeMobileSessionCreateTerminalResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeTerminalFocus,
  RuntimeTerminalResolvePane,
  RuntimeWorktreeTerminalSleepResult
} from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  RUNTIME_GRAPH_RELOAD_TIMEOUT_MS,
  RuntimeGraphReloadLifecycle
} from '../session-graph/runtime-graph-reload-lifecycle'
import { ClientHostedPageReconciliationWindow } from '../browser/client-pages/client-hosted-page-reconciliation-window'
import { ClientSessionTabSelectionStore } from '../client/navigation/client-session-tab-selection'
import { WorktreeTerminalMutationLock } from '../workspaces/lifecycle/worktree-terminal-mutation-lock'
import { RemoteRuntimeTerminalCreateIdempotency } from '../terminal/identity/remote-runtime-terminal-create-idempotency'
import { WorktreeCreateIdempotencyLedger } from '../workspaces/creation/worktree-create-idempotency'
import type { KeyedTrailingEdgeCoalescer } from '../client/events/keyed-trailing-edge-coalescer'
import { createMobileSessionTabsNotifyCoalescer } from '../session-lifecycle/publication/mobile-session-tabs-notify-coalescer'
import { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { createMobileSessionTabsAgentStatusHeartbeat } from '../session-lifecycle/publication/mobile-session-tabs-agent-status-heartbeat'
import { TerminalFocusNavigationCoalescer } from '../terminal/focus/terminal-focus-navigation-coalescer'
import type { PtyControllerInventory } from '../terminal/lifecycle/runtime-pty-controller-contract'
import type {
  PtyRegistrationClaim,
  RuntimeWorktreeTerminalSleepState
} from '../terminal/records/runtime-terminal-state-records'
import { TerminalIntentionalStops } from '../terminal/stop/terminal-intentional-stops'
import {
  TerminalRunFactsRegister,
  type TerminalSpawnCommit
} from '../terminal/lifecycle/terminal-run-facts'
import type { HostScopedWorktreeKey } from '../../../shared/worktree/host-qualified-identity'
import type { TerminalHandleAccess } from '../agent-senders/runtime-agent-sender-associations'
import type { MobileSessionTabSubscription } from './mobile-session-tab-subscription'
import { RuntimeBotConstructionHooks } from './runtime-bot-construction-hooks'
import type { TerminalCursorContext } from '../../../shared/terminal/input/terminal-composer-draft'
import { AttachedWindowPublishers } from '../session-graph/attached-window-publishers'

export abstract class RuntimeSessionIdentityState extends RuntimeBotConstructionHooks {
  protected getLeafKey(tabId: string, leafId: string): string {
    return `${tabId}::${leafId}`
  }
  protected abstract claimIdleShellPromptForPty(ptyId: string): Promise<boolean>
  protected abstract readCaughtUpCursor(ptyId: string, rows?: number): TerminalCursorContext | null
  protected abstract terminalHandleAccess(): TerminalHandleAccess
  protected readonly runtimeId = randomUUID()

  protected readonly startedAt = Date.now()

  protected readonly store!: RuntimeStore | null

  protected readonly clientSettings!: RuntimeClientSettingsController

  protected readonly automation!: RuntimeAutomationController

  protected readonly artifacts = new RuntimeArtifactController()

  protected readonly orchestrationEnvironmentTransport!: OrchestrationEnvironmentTransport | null

  protected readonly orchestrationFederation!: LazyRuntimeOrchestrationFederation

  protected abstract readonly terminalIdentity: TerminalIdentitySource
  protected abstract readonly rendererGraphEpoch: number

  protected graphStatus: RuntimeGraphStatus = 'unavailable'

  protected authoritativeWindowId: number | null = null

  protected readonly windowPublishers = new AttachedWindowPublishers()

  protected headlessGraphFallbackAvailable = false

  /** Unlike the fallback flag, promotion never clears this: a serve host owns its graph for life. */
  protected servesHeadlessGraph = false

  protected pendingHeadlessPromotionWindowId: number | null = null

  protected rendererGeneration: string | null = null

  protected readonly graphReloadLifecycle = new RuntimeGraphReloadLifecycle({
    timeoutMs: RUNTIME_GRAPH_RELOAD_TIMEOUT_MS,
    onSettled: ({ revision, windowId, outcome, durationMs }) => {
      console.info(
        `[runtime-graph] reload revision=${revision} window=${windowId} outcome=${outcome} durationMs=${durationMs}`
      )
    },
    onTimeout: (_revision, windowId) => this.handleGraphReloadTimeout(windowId)
  })

  protected abstract readonly tabs: TerminalIdentitySource['tabs']

  protected legacyStructuredSessionTabIds: readonly string[] = []

  mobileSessionTabsByWorktree = new MobileSessionSnapshotsByWorktree()

  /** Active scoped title authority during an in-flight graph install, so row writes record prior authority. */
  protected activeScopedTitleAuthority: SessionState.ScopedTitleAuthorityObserver | null = null

  abstract storeMobileSessionSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectedOrder?: MainSessionTabRows
  ): RuntimeMobileSessionTabsSnapshot

  /** Version-only bump for an already-stored snapshot without re-projecting main order or retirement proofs. */
  protected bumpMobileSessionSnapshotVersion(
    worktreeId: string,
    stored: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot {
    const bumped = { ...stored, snapshotVersion: stored.snapshotVersion + 1 }
    this.mobileSessionTabsByWorktree.set(worktreeId, bumped)
    return bumped
  }

  protected structuredAgentSessionTabRestorePromise: Promise<void> | null = null

  protected structuredAgentSessionInventoryUnverifiable = false

  protected structuredAgentSessionStartupRestorePromise: Promise<void> | null = null

  protected structuredAgentSessionStartupOpen?: savedChatOpen.AgentSessionRecordStoreStartupOpen

  protected mobileSessionTabsChangeSequence = 0

  protected sessionTabsInventoryPublicationEpoch: number | null = null

  protected sessionTabsInventoryWaiters = new Set<() => void>()

  // Placeholder replies owe a real snapshot after graph publication.
  protected worktreesAwaitingSessionTabsPublication = new Set<string>()

  protected readonly clientHostedPageReconciliation = new ClientHostedPageReconciliationWindow(
    Date.now()
  )

  // Main touches advance stored versions; compare renderer resends against the last accepted renderer stamp.
  // Its occupant and inventory let a later frame name that inventory instead of resending every row.
  protected acceptedRendererMobileSnapshotByWorktree = new Map<
    string,
    SessionState.AcceptedRendererMobileSnapshot
  >()

  // Recreated path ids need occupant fences against pre-delete renderer frames.
  // Clear on successor instance acceptance; identity-less frames remain renderer-generation-fenced.
  protected readonly removedMobileSessionWorktreeIds = new Map<
    string,
    SessionState.RemovedMobileSessionWorktree
  >()

  protected clientSessionTabSelections = new ClientSessionTabSelectionStore()

  // Retried mobile creates share their in-flight mutation instead of spawning twice.
  protected mobileTerminalCreateByMutationId = new Map<
    string,
    Promise<RuntimeMobileSessionCreateTerminalResult>
  >()

  protected readonly terminalCreateIdempotency = new RemoteRuntimeTerminalCreateIdempotency()

  // Concurrent clients share one teardown per host + workspace, never bare workspace id.
  protected terminalSleepByHostWorktree = new Map<
    HostScopedWorktreeKey,
    Promise<RuntimeWorktreeTerminalSleepResult>
  >()

  protected readonly terminalMutationLock = new WorktreeTerminalMutationLock()

  protected terminalSleepStateByHostWorktree = new Map<
    HostScopedWorktreeKey,
    RuntimeWorktreeTerminalSleepState
  >()

  protected terminalSleepGeneration = 0

  protected terminalPaneRecoveryByIdentity = new Map<string, Promise<RuntimeTerminalResolvePane>>()

  // Mobile connection migration and CLI timeout retries reuse the same mutation's worktree create.
  protected readonly worktreeCreateIdempotency = new WorktreeCreateIdempotencyLedger()

  // #7587: hidden renderer graph-sync can time out after a live PTY spawns.
  // In-flight mobile creates let the spawn publish main-side; ordinary renderer spawns must not.
  protected pendingMobileTerminalCreatesByKey = new Map<
    string,
    SessionState.PendingMobileTerminalCreate
  >()

  protected mobileSessionTabListeners = new Set<MobileSessionTabSubscription>()

  protected pendingMobileSessionTabsChangeSequenceByWorktree = new Map<string, number>()

  // Per-repo watermarks replace closed-pane fences while retaining stale-write protection.
  protected terminalTopologyRevisionByRepoId = new Map<string, number>()

  // The candidate receipt owns its exit evidence until publication or cancellation.
  protected pendingPtyRegistrationIncarnations = new Map<string, PtyRegistrationClaim>()

  readonly intentionalPtyStops = new TerminalIntentionalStops((...s) => this.onPtyStopSettled(...s))

  readonly terminalRunFacts = new TerminalRunFactsRegister()

  noteTerminalSpawnCommit(commit: TerminalSpawnCommit, expectedSourceBinding?: unknown): void {
    this.terminalRunFacts.recordSpawnCommit(commit, expectedSourceBinding)
    this.intentionalPtyStops.noteSpawnCommit(commit.id)
  }

  protected readonly mobileSessionTabsNotifyCoalescer: KeyedTrailingEdgeCoalescer =
    createMobileSessionTabsNotifyCoalescer((worktreeId) =>
      this.flushScheduledMobileSessionTabsChanged(worktreeId)
    )

  protected readonly mobileSessionTabsAgentStatusHeartbeat =
    createMobileSessionTabsAgentStatusHeartbeat(
      (ptyId) => this.mobileSessionTabsByWorktree.worktreeIdsForPty(ptyId),
      // Agent status is shown in the host's list alone (`scheduleSessionTabListAgentStatusHeartbeat`).
      (worktreeId) => this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
    )

  // Concurrent focus requests share one host reveal; the latest pane wins.
  protected readonly terminalFocusNavigationCoalescer =
    new TerminalFocusNavigationCoalescer<RuntimeTerminalFocus>()

  protected pendingMobileSessionPtyAggregateInventoryRefresh: Promise<PtyControllerInventory | null> | null =
    null
}
