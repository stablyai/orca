import type { FreshWorkspaceAgentLaunch } from '@/lib/workspace/creation/worktree-startup-payload'
import type { TerminalState } from './terminal-state'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabSplitTarget } from '../slices/tabs/tabs-slice-contract'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../shared/workspace-layout/terminal-tab-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { StartupCommandDelivery } from '../../../../shared/agent-launch/startup/codex-startup-delivery'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { AgentStartedTelemetry } from '../../lib/workspace/creation/worktree-startup-payload'
import type { AiVaultSessionTitle } from '../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type {
  GeneratedTabTitleUpdate,
  RuntimePaneTitleOptions,
  TerminalTabTitleUpdate
} from './tabs/presentation/terminal-tab-title-batch'
import type {
  NativeChatLaunchDraft,
  NativeChatLaunchPrompt
} from '@/lib/agent-session/launch/prompt/native-chat-launch-prompt'
import type { AgentStatusWorktreeShutdownReason } from '../slices/agent-status/contracts/agent-status-contract'
import type {
  TerminalTabCloseReason,
  TerminalTabRetirementPlan
} from './retirement/terminal-tab-retirement'
import type {
  AccountRestartAgent,
  TerminalCreationExecutionFacts,
  AutomaticAgentResumeClaim,
  CodexRestartConsent,
  CodexRestartNotice,
  HydrateWorkspaceSessionOptions
} from './terminal-contracts'

/** Main's answer to a sleep it ran; on success, the wake records it keeps (null: another host's). */
export type HostTerminalStop =
  | { failed: false; records: readonly SleepingAgentSessionRecord[] | null }
  | { failed: true; stoppedPtyIds: readonly string[] }

export type RetainedTerminalWorkspace = 'shared' | 'replaced'

export type TerminalActions = {
  setTerminalStartupRestorationReady: (value: boolean) => void
  setRecentQuickCommandForGroup: (groupId: string, quickCommandId: string) => void
  claimAutomaticAgentResume: (tabId: string, claim: AutomaticAgentResumeClaim) => void
  seedNativeChatLaunchPrompt: (prompt: NativeChatLaunchPrompt) => void
  markNativeChatLaunchPromptFailed: (tabId: string) => void
  clearNativeChatLaunchPrompt: (tabId: string) => void
  seedNativeChatLaunchDraft: (draft: NativeChatLaunchDraft) => void
  markNativeChatLaunchDraftAdopted: (tabId: string) => void
  resolveNativeChatLaunchDraft: (
    tabId: string,
    resolution: Pick<NativeChatLaunchDraft, 'createdAt' | 'text'>
  ) => void
  clearNativeChatLaunchDraft: (tabId: string) => void
  markDefaultTerminalTabsApplied: (worktreeId: string) => void
  setHydrationSucceeded: (value: boolean) => void
  consumePendingSnapshot: (ptyId: string) => {
    snapshot: string
    cols?: number
    rows?: number
    isAlternateScreen?: boolean
  } | null
  consumePendingColdRestore: (ptyId: string) => {
    scrollback: string
    cwd: string
  } | null
  /** Atomically publishes runtime and unified tab ownership, layout, ordering, and focus. */
  createTab: (
    worktreeId: string,
    targetGroupId?: string,
    shellOverride?: string,
    options?: {
      pendingActivationSpawn?: boolean
      initialPtyId?: string
      executionFacts?: TerminalCreationExecutionFacts
      /** Stable leaf identity: an already-live pane's, or a host launch's pane before its process. */
      initialLeafId?: string
      /** Published atomically with the tab so its first mount cannot spawn a bare shell. */
      pendingStartup?: TerminalState['pendingStartupByTabId'][string]
      /** The first terminal's cwd only, published with the tab so whoever starts it reads it. */
      initialCwd?: string
      /** Published atomically with pendingStartup for automatic resume ownership. */
      automaticResumeClaim?: AutomaticAgentResumeClaim
      activate?: boolean
      /** Places the new tab immediately after this in-group tab on initial draw and in main. */
      afterTabId?: string
      /** Creates the tab in a new split group instead of targetGroupId. */
      split?: TabSplitTarget
      recordInteraction?: boolean
      id?: string
      /** `id` is a mirrored host tab's `web-terminal-` id, minted here and never taken from IPC. */
      mirroredHostTab?: boolean
      launchAgent?: TuiAgent
      /** The pane a host `agent.launch` laid out before its agent existed, while its fate is open. */
      agentLaunchPane?: TerminalTab['agentLaunchPane']
      quickCommandLabel?: string | null
      viewMode?: Tab['viewMode']
      startupCwd?: string
      forceHostRuntime?: boolean
      /** Force immediate local draw for callers that mutate the new tab synchronously right after createTab. */
      drawLocally?: boolean
    }
  ) => TerminalTab
  openNewTerminalTabInActiveWorkspace: (groupId: string) => Promise<void>
  /** Synchronous retirement: provider teardown starts before state removal but is never awaited. */
  closeTab: (
    tabId: string,
    opts?: {
      recordInteraction?: boolean
      reason?: TerminalTabCloseReason
      captureRecentlyClosed?: boolean
      remoteCloseOwnedByHost?: boolean
      /** See closeUnifiedTab. */
      preserveWorktreeSelection?: boolean
      localPtyTeardownOwnedExternally?: boolean
      precomputedRetirementPlan?: TerminalTabRetirementPlan
    }
  ) => void
  reorderTabs: (worktreeId: string, tabIds: string[]) => void
  setTabBarOrder: (worktreeId: string, order: string[]) => void
  setActiveTab: (tabId: string) => void
  setActiveTabForWorktree: (worktreeId: string, tabId: string) => void
  /** Resolve the canonical legacy terminal-tab owner key for renderer lifecycle guards. */
  getTerminalTabOwnerWorktreeId?: (tabId: string) => string | null
  updateTabTitle: (tabId: string, title: string) => void
  updateTabTitles: (updates: readonly TerminalTabTitleUpdate[]) => void
  setAiVaultTabTitle: (tabId: string, aiVaultTitle: AiVaultSessionTitle | null) => void
  setGeneratedTabTitleFromAgentPrompt: (
    paneKey: string,
    prompt: string,
    options?: {
      replaceExistingGeneratedTitle?: boolean
    }
  ) => void
  setGeneratedTabTitlesFromAgentPrompts: (updates: readonly GeneratedTabTitleUpdate[]) => void
  clearTabLaunchAgent: (tabId: string) => void
  /** alsoTabTitle applies updateTabTitle in the same store update. */
  setRuntimePaneTitle: (
    tabId: string,
    paneId: number,
    title: string,
    options?: RuntimePaneTitleOptions
  ) => void
  clearRuntimePaneTitle: (tabId: string, paneId: number) => void
  setTabCustomTitle: (
    tabId: string,
    title: string | null,
    opts?: {
      recordInteraction?: boolean
      /** The tab takes its new session's saved name; not a rename, so no saved name changes. */
      followsSession?: true
    }
  ) => void
  setTabColor: (tabId: string, color: string | null, opts?: { recordInteraction?: boolean }) => void
  /** What the tab keeps about the launch that laid out one of its panes; undefined clears it.
   *  `remount` remounts the tab's panes, so one whose spawn was refused spawns again. */
  setTabAgentLaunchPane: (
    tabId: string,
    launchPane: TerminalTab['agentLaunchPane'],
    options?: { remount?: boolean }
  ) => void
  /** Binds only live tabs and migrates replacement identity state before publishing ownership. */
  updateTabPtyId: (tabId: string, ptyId: string, replacedPtyId?: string) => void
  /** Reconciles exact exits; bulk clear intentionally retains relay-grace identity. */
  clearTabPtyId: (
    tabId: string,
    ptyId?: string,
    options?: { preserveSharedPtyState?: boolean; skipActivityBump?: boolean }
  ) => void
  /** Protects a tab from orphan cleanup after an unverified PTY loss. */
  markUnverifiedPtyLoss: (tabId: string) => void
  /** Records the relay's own answer that a PTY id is gone; the one `exited` a respawn may act on. */
  markPtySourceDisowned: (ptyId: string) => void
  /** Awaited verified shutdown; unlike closeTab, physical teardown gates the state commit. */
  shutdownWorktreeTerminals: (
    worktreeId: string,
    opts?: {
      keepIdentifiers?: boolean
      shutdownReason?: AgentStatusWorktreeShutdownReason
      sleepingPaneKeys?: string[]
      expectedRuntimePtyIds?: string[]
      backendOwnsPtyTeardown?: boolean
      preserveWorkspace?: () => RetainedTerminalWorkspace | undefined
      /** Main stops these terminals itself: the window only guards and then commits its panes. */
      hostStop?: Promise<HostTerminalStop>
      onAdmitted?: () => void
    }
  ) => Promise<void>
  /** Captures resumable pane evidence and publishes suppression before exact physical teardown. */
  shutdownCompletedAgentPaneForHibernation: (
    worktreeId: string,
    opts: {
      paneKey: string
      tabId: string
      leafId: string
      ptyId: string
      expectedRuntimePtyId?: string
      /** Re-checked after main's sleep admission: the user may have come back to the pane meanwhile. */
      stillEligible?: () => Promise<boolean>
    }
  ) => Promise<void>
  suppressPtyExit: (ptyId: string) => void
  consumeSuppressedPtyExit: (ptyId: string) => boolean
  isPtyShutdownPending: (ptyId: string) => boolean
  /** Codex also marks its restart notices answered. */
  queuePaneAccountRestarts: (
    ptyIds: string[],
    agent: AccountRestartAgent,
    options?: {
      codexConsentByPtyId?: Readonly<Record<string, CodexRestartConsent>>
    }
  ) => void
  discardPendingPaneAccountRestarts: (
    agent: AccountRestartAgent,
    keepPtyIds?: ReadonlySet<string>
  ) => void
  consumePendingPaneAccountRestart: (ptyId: string) => AccountRestartAgent | null
  markCodexRestartNotices: (
    notices: (Pick<CodexRestartNotice, 'previousAccountLabel' | 'nextAccountLabel'> &
      Partial<Pick<CodexRestartNotice, 'previousAccountId' | 'nextAccountId' | 'laneKey'>> & {
        ptyId: string
      })[]
  ) => string[]
  clearCodexRestartNotice: (ptyId: string) => void
  dismissCodexRestartNotices: (ptyIds: string[]) => void
  /** Atomically cancels and dismisses a queued Codex restart only while it is still pending (unclaimed). */
  cancelPendingCodexRestart: (ptyId: string) => boolean
  /** Synchronously invalidates or retargets matched-lane Codex notices before an async switch scan runs. */
  invalidateCodexNoticesForAccountChange: (args: {
    isLaneInScope: (laneKey: string) => boolean
    nextAccountId?: string | null
    nextAccountLabel: string
  }) => void
  reopenCodexRestartPrompt: (ptyId: string) => void
  replaceTerminalLayoutPanePtyId: (tabId: string, leafId: string, ptyId: string) => void
  setTabPaneExpanded: (tabId: string, expanded: boolean) => void
  setTabCanExpandPane: (tabId: string, canExpand: boolean) => void
  setTabLayout: (tabId: string, layout: TerminalLayoutSnapshot | null) => void
  /** Client-local park scrollback for a tab. Never uploaded; read via `resolveLeafScrollback`. */
  setTabLocalOnlyScrollback: (tabId: string, buffersByLeafId: Record<string, string> | null) => void
  syncPaneDetachPtyOwnership: (args: {
    detachedLeafId: string
    detachedPtyId: string | null
    sourceLayout: TerminalLayoutSnapshot
    sourceTabId: string
    targetTabId: string
  }) => void
  queueTabStartupCommand: (
    tabId: string,
    startup: {
      command?: string
      delivery?: 'terminal-paste'
      startupCommandDelivery?: StartupCommandDelivery
      env?: Record<string, string>
      envToDelete?: string[]
      launchConfig?: SleepingAgentLaunchConfig
      resumeProviderSession?: AgentProviderSessionMetadata
      resumeOrigin?: 'saved'
      launchToken?: string
      launchAgent?: TuiAgent
      freshAgentLaunch?: FreshWorkspaceAgentLaunch
      agentArgsOverride?: string | null
      draftPrompt?: string
      sessionOptions?: Record<string, SessionOptionValue>
      initialAgentStatus?: {
        agent: TuiAgent
        prompt: string
      }
      showSessionRestoredBanner?: boolean
      telemetry?: AgentStartedTelemetry
    }
  ) => void
  queueTabInitialCwd: (tabId: string, cwd: string) => void
  consumeTabInitialCwd: (tabId: string) => string | null
  consumeTabStartupCommand: (
    tabId: string,
    expected?: TerminalState['pendingStartupByTabId'][string]
  ) => {
    command?: string
    delivery?: 'terminal-paste'
    startupCommandDelivery?: StartupCommandDelivery
    env?: Record<string, string>
    envToDelete?: string[]
    launchConfig?: SleepingAgentLaunchConfig
    resumeProviderSession?: AgentProviderSessionMetadata
    resumeOrigin?: 'saved'
    launchToken?: string
    launchAgent?: TuiAgent
    freshAgentLaunch?: FreshWorkspaceAgentLaunch
    agentArgsOverride?: string | null
    draftPrompt?: string
    sessionOptions?: Record<string, SessionOptionValue>
    initialAgentStatus?: {
      agent: TuiAgent
      prompt: string
    }
    showSessionRestoredBanner?: boolean
    telemetry?: AgentStartedTelemetry
  } | null
  queueTabIssueCommandSplit: (
    tabId: string,
    issueCommand: {
      command: string
      env?: Record<string, string>
    }
  ) => void
  consumeTabIssueCommandSplit: (tabId: string) => {
    command: string
    env?: Record<string, string>
  } | null
  setCacheTimerStartedAt: (key: string, ts: number | null) => void
  recordTerminalInput: (paneKey: string, timestamp?: number) => void
  seedCacheTimersForIdleTabs: () => void
  setDeferredSshReconnectTargets: (targetIds: string[]) => void
  removeDeferredSshReconnectTarget: (targetId: string) => void
  removeDeferredSshSessionId: (tabId: string) => void
  /** Hydrates canonical rows first, then transfers normalized pane authority post-publication. */
  hydrateWorkspaceSession: (
    session: WorkspaceSessionState,
    options?: HydrateWorkspaceSessionOptions
  ) => void
  /** Publishes wake hints without spawning; global completion alone opens the readiness gate. */
  reconnectPersistedTerminals: (signal?: AbortSignal) => Promise<void>
}
