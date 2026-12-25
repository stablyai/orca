import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AgentStartedTelemetry } from '@/lib/workspace/creation/worktree-startup-payload'
import type { ClosedTerminalTabTombstonesByTabId } from '../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import type { PendingWorktreeCreation } from '../creation/pending-worktree-creation'

export type WorktreeActivationStore = Partial<WorktreeRuntimeOwnerState> & {
  tabsByWorktree: Record<string, { id: string }[]>
  pendingWorktreeCreations?: Record<string, PendingWorktreeCreation>
  closedTerminalTabTombstonesByTabId?: ClosedTerminalTabTombstonesByTabId
  defaultTerminalTabsAppliedByWorktreeId: Record<string, true>
  createTab: (
    worktreeId: string,
    targetGroupId?: string,
    shellOverride?: string,
    options?: {
      pendingActivationSpawn?: boolean
      launchAgent?: TuiAgent
      recordInteraction?: boolean
      viewMode?: Tab['viewMode']
      activate?: boolean
      pendingStartup?: {
        command: string
        env?: Record<string, string>
        launchConfig?: SleepingAgentLaunchConfig
        resumeProviderSession?: AgentProviderSessionMetadata
        launchToken?: string
        launchAgent?: TuiAgent
        draftPrompt?: string
        initialAgentStatus?: { agent: TuiAgent; prompt: string }
        showSessionRestoredBanner?: boolean
        telemetry?: AgentStartedTelemetry
      }
    }
  ) => { id: string }
  setActiveTab: (tabId: string) => void
  setTabCustomTitle: (
    tabId: string,
    title: string | null,
    opts?: { recordInteraction?: boolean }
  ) => void
  setTabColor: (tabId: string, color: string | null) => void
  markDefaultTerminalTabsApplied: (worktreeId: string) => void
  reconcileWorktreeTabModel: (worktreeId: string) => { renderableTabCount: number }
  queueTabIssueCommandSplit: (
    tabId: string,
    startup: { command: string; env?: Record<string, string> }
  ) => void
  queueTabInitialCwd: (tabId: string, cwd: string) => void
}

export type InitialTerminalOptions = {
  /** Only the creation owner may seed a plain surface before its pending entry is cleared. */
  worktreeCreationId?: string
  activateCreatedTabs?: boolean
  backendStartupTerminalSpawned?: boolean
  /** Create a preserved fallback startup beside setup/default terminals. */
  createNewTerminalForStartup?: boolean
  /** Explicit empty rows preserve last-close tombstones during passive startup. Deliberate activation may request a usable surface unless the caller supplies its own; background creation leaves this unset. */
  reseedEmptiedWorkspace?: boolean
  // Native-chat callers provide their own primary surface; setup/issue work still runs without seeding an extra shell.
  callerProvidesSurface?: boolean
  /** The user deliberately opened this workspace with no surface choice, so it may open their
   *  default agent chat instead of a bare shell. */
  seedUserDefaultSurface?: boolean
  initialCwd?: string
  /** Names the Setup tab this seeding opens. */
  onSetupTabCreated?: (tabId: string) => void
  /** The host a create targeted: a same-path twin on another host cannot make the owner ambiguous. */
  executionHostId?: ExecutionHostId
}
