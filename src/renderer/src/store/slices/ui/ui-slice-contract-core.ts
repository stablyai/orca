import type {
  AgentSubjectRead,
  AgentSubjectReadIntent
} from '@/attention/agent-subject-read-actions'
import type { StateCreator } from 'zustand'
import type {
  FleetViewIntent,
  FleetViewRequest
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-view-request'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AppState } from '../../types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { JiraIssue } from '../../../../../shared/jira/jira-types'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { GitHubItemOpenAct } from '@/lib/work-items/github/github-item-open-act'
import type { TaskProvider } from '../../../../../shared/work-items/task-providers'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { LaunchSource } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TaskResumeState, TopLevelView } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type {
  AutomationListBotFilter,
  AutomationRunPageOrigin,
  AutomationsPageLocation,
  AutomationsPageVisitMode
} from './automations-page-location'

/** Open an automation (runId null) or one of its runs once its host's list has loaded. */
export type PendingAutomationRunNavigation = {
  automationId: string
  runId: string | null
  hostId?: ExecutionHostId
  /** With runId null: open the automation's run history instead of its detail. */
  paneTab?: 'overview' | 'runs'
  /** With a runId: where Escape returns; defaults to the automation detail. */
  origin?: AutomationRunPageOrigin
}

export type PendingSidebarWorktreeReveal = {
  rowKey?: string
  worktreeId: string
  executionHostId?: ExecutionHostId
  behavior: 'auto' | 'smooth'
  highlight?: boolean
  beginRename?: boolean
  keepFolds?: boolean
}

export type PendingSidebarRowReveal = {
  rowKey: string
  behavior: 'auto' | 'smooth'
  highlight?: boolean
}

export type AgentSendPopoverTargetMode = {
  id: string
  instanceId: string
  worktreeId: string
  source: 'diff-notes' | 'browser-annotations'
  prompt: string
  label: string
  launchSource: LaunchSource
  eligiblePaneKeys: string[]
  disabledPaneKeys: Record<string, string>
  status: 'open' | 'sending' | 'error'
  sendingPaneKey?: string
  error?: string
  onPromptDelivered?: () => void
  canSendPrompt?: () => boolean
  /** Told the send's own result the moment the prompt is handed to an agent. */
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
}

export type OpenAgentSendPopoverTargetModeArgs = {
  id: string
  worktreeId: string
  source: AgentSendPopoverTargetMode['source']
  prompt: string
  label: string
  launchSource: LaunchSource
  onPromptDelivered?: () => void
  canSendPrompt?: () => boolean
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
}

export type TaskPageData = {
  preselectedRepoId?: string
  prefilledName?: string
  taskSource?: TaskProvider
  openGitHubWorkItem?: GitHubWorkItem
  openGitHubSourceContext?: TaskSourceContext | null
  openGitHubInitialTab?: 'conversation' | 'checks' | 'files'
  /** Bumped by each user open of the item; its dialog may wake a stopped WSL distro once per act (E9). */
  openGitHubOpenAct?: GitHubItemOpenAct
  openGitLabWorkItem?: GitLabWorkItem
  openGitLabSourceContext?: TaskSourceContext | null
  openLinearIssue?: LinearIssue
  openLinearSourceContext?: TaskSourceContext | null
  openJiraIssue?: JiraIssue
  openJiraSourceContext?: TaskSourceContext | null
}

export type NewWorkspaceDraft = {
  repoId: string | null
  // Why: project-first creation uses these when present; old drafts keep using only repoId during the additive migration.
  projectId?: string | null
  projectGroupId?: string | null
  hostId?: ExecutionHostId | null
  projectHostSetupId?: string | null
  name: string
  prompt: string
  note: string
  attachments: string[]
  linkedWorkItem: {
    provider?: 'github' | 'gitlab' | 'linear' | 'jira'
    type: 'issue' | 'pr' | 'mr'
    number: number
    title: string
    url: string
    linearIdentifier?: string
    linearBranchName?: string
    jiraIdentifier?: string
    repoId?: string
  } | null
  /** Preserve where provider data came from, separately from the host chosen to run the workspace. */
  taskSourceContext?: TaskSourceContext | null
  linkedTaskSourceContext?: TaskSourceContext | null
  agent: TuiAgent
  linkedIssue: string
  linkedPR: number | null
  /** GitLab parallels — number for an issue, iid for an MR. Optional so pre-GitLab drafts still load without migration. */
  linkedGitLabIssue?: number | null
  linkedGitLabMR?: number | null
  // Why: repo-scoped start ref from the "Start from" picker; absent means "use the repo's effective base ref".
  baseBranch?: string
  // False keeps a restored base-ref choice out of the name pill; legacy drafts omit this and restore as a branch pick.
  baseBranchNamesWorkspace?: boolean
  // Why: review worktrees start from a head ref/SHA while Source Control compares against the provider target branch.
  compareBaseRef?: string
}

export type UiViewHistory =
  | 'terminal'
  | 'settings'
  | 'tasks'
  | 'activity'
  | 'automations'
  | 'space'
  | 'skills'
  | 'plugins'
  | 'artifacts'
  | 'mobile'
  | 'fleet'

export type DiffNotesSendMenuOpenRequest = {
  worktreeId: string
  fileId: string
  tabId: string
  nonce: number
  issuedAt: number
}

export type UISliceCore = {
  sidebarOpen: boolean
  sidebarWidth: number
  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  setSidebarWidth: (width: number) => void
  agentSendPopoverTargetMode: AgentSendPopoverTargetMode | null
  openAgentSendPopoverTargetMode: (args: OpenAgentSendPopoverTargetModeArgs) => void
  closeAgentSendPopoverTargetMode: (id?: string, instanceId?: string) => void
  sendPromptToSidebarAgentTarget: (paneKey: string) => Promise<boolean>
  /** Shortcut request for the active notes menu; issuedAt expires requests the menu never consumed. */
  diffNotesSendMenuOpenRequest: DiffNotesSendMenuOpenRequest | null
  /** Open Changes and its notes menu only when the selected copy has a sendable note. */
  openDiffNotesSendMenuForActiveWorktree: () => boolean
  consumeDiffNotesSendMenuOpenRequest: (request: DiffNotesSendMenuOpenRequest) => boolean
  /** Persisted read timestamps by pane; absent ack or newer stateStartedAt makes the row unvisited. */
  acknowledgedAgentsByPaneKey: Record<string, number>
  /** `explicit` only from a user action on the row (Mark read, a jump, a dashboard ack). */
  acknowledgeAgents: (
    paneKeys: string[],
    reads?: readonly AgentSubjectRead[],
    intent?: AgentSubjectReadIntent
  ) => void
  unacknowledgeAgents: (paneKeys: string[]) => void
  /** Per-pane cutoffs used to hide activity entries cleared by the user. */
  activityClearedAtByPaneKey: Record<string, number>
  applyActivityClearedAt: (patch: Record<string, number | null>) => void
  /** Session-local protection for turns explicitly marked unread. */
  manuallyUnreadTurnsByPaneKey: Record<string, number>
  clearManuallyUnreadTurns: (paneKeys: string[]) => void
  activeView: TopLevelView
  previousViewBeforeTasks: Exclude<UiViewHistory, 'tasks'>
  previousViewBeforeSettings: Exclude<UiViewHistory, 'settings'>
  previousViewBeforeActivity: Exclude<UiViewHistory, 'activity'>
  previousViewBeforeAutomations: Exclude<UiViewHistory, 'automations'>
  previousViewBeforeSpace: Exclude<UiViewHistory, 'space'>
  previousViewBeforeSkills: Exclude<UiViewHistory, 'skills'>
  previousViewBeforeMobile: Exclude<UiViewHistory, 'mobile'>
  previousViewBeforePlugins: Exclude<UiViewHistory, 'plugins'>
  previousViewBeforeArtifacts: Exclude<UiViewHistory, 'artifacts'>
  previousViewBeforeFleet: Exclude<UiViewHistory, 'fleet'>
  /** Whose fleet the Fleet page shows: this coordinator or a paired server's. */
  fleetView: FleetViewRequest
  setActiveView: (view: UISliceCore['activeView']) => void
  taskPageData: TaskPageData
  taskResumeState: TaskResumeState | undefined
  setTaskResumeState: (updates: Partial<TaskResumeState>) => void
  taskListPosition: { contextKey: string; page: number; scrollTop: number } | null
  setTaskListPosition: (position: UISliceCore['taskListPosition']) => void
  githubTaskDrawerWorkItem: GitHubWorkItem | null
  setGithubTaskDrawerWorkItem: (item: GitHubWorkItem | null) => void
  /** The newest open act a dialog has spent; a remount at or below it reads passively (E9). */
  consumedGitHubOpenAct: number
  /** True once per act: the first dialog pass that sees it spends it. */
  consumeGitHubOpenAct: (act: number) => boolean
  newWorkspaceDraft: NewWorkspaceDraft | null
  openTaskPage: (
    data?: UISliceCore['taskPageData'],
    /** inPage: a row or detail open from inside Tasks, which is no new entry into its list (E9). */
    options?: { recordTasksInteraction?: boolean; inPage?: boolean }
  ) => void
  /** The user's latest entry into Tasks and the source it shows; that source's first list pass may wake WSL (E9). */
  taskOpenAct: { nonce: number; source: TaskProvider }
  consumedTaskOpenActNonce: number
  /** Records an entry into Tasks showing the requested source. */
  recordTaskOpenAct: (requested: TaskProvider | undefined) => void
  /**
   * Spends the entry once: its source if unspent, else null. A list pass names its own `source`, so it
   * spends only an entry into that source and leaves another source's entry for that source's list.
   * `shownProviders`: the page's providers; an entry into one it hides is an entry into its fallback.
   */
  consumeTaskOpenAct: (
    source?: TaskProvider,
    shownProviders?: readonly TaskProvider[]
  ) => TaskProvider | null
  /** Bumped only by the user's Tasks project pick, so a repo set changed elsewhere is no list act (E9). */
  taskRepoPickNonce: number
  recordTaskRepoPick: () => void
  closeTaskPage: () => void
  openActivityPage: () => void
  closeActivityPage: () => void
  selectedAutomationId: string | null
  setSelectedAutomationId: (id: string | null) => void
  pendingAutomationRunNavigation: PendingAutomationRunNavigation | null
  setPendingAutomationRunNavigation: (navigation: PendingAutomationRunNavigation | null) => void
  /** A history replay's target sub-page; the Automations page applies it and clears it. */
  automationsPageLocationRequest: AutomationsPageLocation | null
  setAutomationsPageLocationRequest: (location: AutomationsPageLocation | null) => void
  /** Record a settled Automations sub-page in back/forward history. */
  /** Record a settled Automations sub-page in back/forward history. */
  recordAutomationsPageVisit: (location: AutomationsPageLocation) => void
  /** How the next recorded sub-page enters history; consumed by the next record. */
  /** Set when the user opens Automations (sidebar, deep link, Back/Forward); the page then
   *  focuses its title once. A page restored at launch or on reload leaves focus alone. */
  automationsPageFocusTitleOnOpen: boolean
  setAutomationsPageFocusTitleOnOpen: (value: boolean) => void
  automationsPageNextVisitMode: AutomationsPageVisitMode
  setAutomationsPageNextVisitMode: (mode: AutomationsPageVisitMode) => void
  openAutomationsPage: () => void
  /** The bot filter the Automations list applies next; the page applies it and clears it, and any
   *  other way of opening or leaving the page drops it. */
  automationsPageBotFilterRequest: AutomationListBotFilter | null
  setAutomationsPageBotFilterRequest: (bot: AutomationListBotFilter | null) => void
  closeAutomationsPage: () => void
  openSpacePage: () => void
  closeSpacePage: () => void
  openSkillsPage: () => void
  closeSkillsPage: () => void
  /** The template Bot templates last showed; it reopens on it. Null shows the first. */
  botTemplateSelected: string | null
  selectBotTemplate: (templateId: string) => void
  pendingSkillShareId: string | null
  openSkillShare: (shareId: string) => void
  clearPendingSkillShare: () => void
  /** Set when another surface links straight to the page's shared-links view. */
  pendingSkillsSharedView: boolean
  openSkillsSharedLinks: () => void
  clearPendingSkillsSharedView: () => void
  openArtifactsPage: () => void
  closeArtifactsPage: () => void
  openMobilePage: () => void
  closeMobilePage: () => void
  openFleetPage: (request?: {
    target?: RuntimeClientTarget
    intent?: FleetViewIntent
    label?: string
    hostId?: string
  }) => void
  closeFleetPage: () => void
  openPluginsPage: () => void
  closePluginsPage: () => void
  setNewWorkspaceDraft: (draft: NonNullable<UISliceCore['newWorkspaceDraft']>) => void
  clearNewWorkspaceDraft: () => void
  pendingRevealWorktree: PendingSidebarWorktreeReveal | null
  pendingRevealSidebarRow: PendingSidebarRowReveal | null
  revealWorktreeInSidebar: (
    worktreeId: string,
    options?: {
      rowKey?: string
      behavior?: PendingSidebarWorktreeReveal['behavior']
      highlight?: boolean
      beginRename?: boolean
      keepFolds?: boolean
      executionHostId?: ExecutionHostId
    }
  ) => void
  revealSidebarRow: (
    rowKey: string,
    options?: {
      behavior?: PendingSidebarRowReveal['behavior']
      highlight?: boolean
    }
  ) => void
}

export type UISliceSet = Parameters<StateCreator<AppState, [], [], UISliceCore>>[0]
export type UISliceGet = Parameters<StateCreator<AppState, [], [], UISliceCore>>[1]
