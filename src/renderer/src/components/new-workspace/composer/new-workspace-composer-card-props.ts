import type { StartPageComposerProps } from '@/lib/workspace/creation/start-page-composer-props'
import type { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentComboboxSurfaceRows } from '@/components/agent/agent-combobox-surface-items'
import type { ComposerAgentRows } from '@/hooks/composer-state/card-projection/composer-agent-rows-target'
import type RepoCombobox from '@/components/repo/RepoCombobox'
import type { PluginTaskSessionOptions } from '@/lib/plugin-task-session-options'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import type { ProjectHostSetupOption } from '@/lib/workspace/creation/project-host-setup-options'
import type { SetupConfig } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { WorkspaceCreateErrorDisplay } from '@/lib/workspace/creation/workspace-create-error-format'
import type { SmartNameMode } from '../../../../../shared/new-workspace/smart-workspace-source-results'

import type {
  SmartWorkspaceNameFieldProps,
  SmartWorkspaceNameSelection
} from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { SetupAgentStartupPolicy } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { SparsePreset } from '../../../../../shared/worktree/create-types'
import type { SshConnectionStatus } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

import type { EphemeralVmRecipeOption } from '../run-target/run-target-options'

type RepoOption = React.ComponentProps<typeof RepoCombobox>['repos'][number]

export const EMPTY_PROJECT_OPTIONS: NewWorkspaceProjectOption[] = []
export const EMPTY_PROJECT_HOST_SETUP_OPTIONS: ProjectHostSetupOption[] = []
export const EMPTY_EPHEMERAL_VM_RECIPES: EphemeralVmRecipeOption[] = []

export type ComposerSetupFailure = {
  exitCode?: number | null
  errorOutput?: string | null
}

export type ComposerPageSections = {
  nameRow: React.RefObject<HTMLDivElement | null>
  box: React.RefObject<HTMLDivElement | null>
  projectSection: React.ReactNode
  runTargetSection: React.ReactNode
  nameSection: React.ReactNode
  memberBranchesSection: React.ReactNode
  advancedSection: React.ReactNode
  host: { name: string; status: string; connect: string }
  projectErrorId: string
  onAddProject: () => void
  disabledReason: string | undefined
}

type ComposerPageLayout = StartPageComposerProps & {
  Composer: React.ComponentType<
    NewWorkspaceComposerCardProps & StartPageComposerProps & ComposerPageSections
  >
}

export type NewWorkspaceComposerCardProps = {
  contextualTourSource?: string
  containerClassName?: string
  contentClassName?: string
  composerRef?: React.RefObject<HTMLDivElement | null>
  nameInputRef?: React.RefObject<HTMLInputElement | null>
  quickAgent: string | null
  agentSurfaceRows?: AgentComboboxSurfaceRows
  disabledTuiAgents?: readonly TuiAgent[]
  /** The Default the picker marks, from the same preferences that preselect the agent. */
  defaultTuiAgent: GlobalSettings['defaultTuiAgent'] | undefined
  onSetDefaultAgent: (next: TuiAgent | 'blank') => void
  agentPickerDraft?: AgentPickerDraft
  agentSetupDisabled?: boolean
  onQuickAgentChange: (
    agent: string | null,
    surface?: AgentComboboxSurfaceRows['surface'],
    draft?: AgentPickerDraft,
    entry?: AgentPickerEntry
  ) => void
  /** Where the quick agent would start; null keeps the picker's plain agent list. */
  agentRows?: ComposerAgentRows | null
  /** Present only when the opener prefilled an agent prompt. */
  agentDraft?: string | null
  onAgentDraftChange?: (value: string) => void
  /** Session options the opener pinned; described under the agent prompt. */
  agentSessionOptions?: PluginTaskSessionOptions
  eligibleRepos: readonly RepoOption[]
  selectedRepo?: RepoOption | null
  repoId: string
  projectOptions?: NewWorkspaceProjectOption[]
  selectedProjectId?: string | null
  selectedRepoIsGit: boolean
  onRepoChange: (value: string, hostId?: ExecutionHostId) => void
  onProjectChange: (value: string) => void
  projectHostSetupOptions?: ProjectHostSetupOption[]
  selectedProjectHostSetupId?: string | null
  onProjectHostSetupChange?: (setupId: string) => void
  /** Set while there is no project: the hosts to run on instead of the project's own. */
  noProjectRunOn?: {
    options: ProjectHostSetupOption[]
    hostId: ExecutionHostId
    onChange: (setupId: string) => void
  } | null
  ephemeralVmRecipes?: EphemeralVmRecipeOption[]
  selectedEphemeralVmRecipeId?: string | null
  onEphemeralVmRecipeChange?: (recipeId: string | null) => void
  ephemeralVmRecipeError?: string | null
  repoBackedSearchRepos?: readonly RepoOption[]
  repoBackedSourcesDisabled?: boolean
  allowSmartNameAddProject?: boolean
  smartNameRepoSwitchTarget?: 'project' | 'task-source'
  primaryActionLabel: string
  /** Unified sidebar: draws the same sections as the start page instead of the dialog's form. */
  startPage?: ComposerPageLayout
  projectLabel?: string
  projectPlaceholder?: string
  emptyProjectMessage?: string
  showAddProjectButton?: boolean
  /** Locks the project picker to the current project window's claimed project. */
  projectLocked?: boolean
  name: string
  onNameValueChange: (value: string) => void
  pendingEmojiShortcodes: PendingWorkspaceEmojiShortcodes
  branchNameOverride: string | undefined
  onBranchNameOverrideChange: (value: string | undefined) => void
  baseBranch?: string
  onBaseBranchChange?: (value: string | undefined) => void
  startFromResetHint?: string | null
  parentWorktreeId?: string | null
  onParentWorktreeIdChange?: (value: string | null) => void
  selectedRepoExecutionHostId?: ExecutionHostId | null
  selectedRepoProjectId?: string | null
  activeFolderWorkspaceId?: string | null
  onSmartGitHubItemSelect: SmartWorkspaceNameFieldProps['onGitHubItemSelect']
  onSmartGitLabItemSelect: (item: GitLabWorkItem) => void
  onSmartBranchSelect: (refName: string, localBranchName: string) => void
  onSmartNameModeChange?: (mode: SmartNameMode) => void
  smartNameMode?: SmartNameMode
  onSmartLinearIssueSelect: (issue: LinearIssue) => void
  onSmartJiraIssueSelect?: SmartWorkspaceNameFieldProps['onJiraIssueSelect']
  onOpenJiraSettings?: () => void
  smartNameSelection: SmartWorkspaceNameSelection | null
  onClearSmartNameSelection: () => void
  githubNumberChoice?: SmartWorkspaceNameFieldProps['githubNumberChoice']
  reuseEligibleBranch?: string | null
  canReuseSelectedBranch: boolean
  reuseSelectedBranch: boolean
  onReuseSelectedBranchChange: (next: boolean) => void
  onOpenSelectedBranchWorkspace?: () => void
  showCreateMultiple?: boolean
  createMultiple?: boolean
  onCreateMultipleChange?: (next: boolean) => void
  smartNameGitHubSourceContext?: TaskSourceContext | null
  smartNameJiraSourceContext?: TaskSourceContext | null
  forkPushWarning: string | null
  detectedAgentIds: Set<TuiAgent> | null
  onOpenAgentSettings: (invoker: HTMLButtonElement) => void
  advancedOpen: boolean
  setupChoiceRevealRequest: number
  onSetupChoiceRevealed: () => void
  onToggleAdvanced: () => void
  createDisabled: boolean
  projectError: string | null
  creating: boolean
  onCreate: () => void
  note: string
  linkedWorkItem?: LinkedWorkItemSummary | null
  onNoteChange: (value: string) => void
  setupConfig: SetupConfig | null
  setupFailure?: ComposerSetupFailure | null
  requiresExplicitSetupChoice: boolean
  setupDecision: 'run' | 'skip' | null
  /** What the project's setup policy fills in. */
  defaultSetupDecision?: 'run' | 'skip' | null
  onSetupDecisionChange: (value: 'run' | 'skip') => void
  setupAgentStartupPolicy: SetupAgentStartupPolicy
  onSetupAgentStartupPolicyChange: (value: SetupAgentStartupPolicy) => void
  shouldWaitForSetupCheck: boolean
  resolvedSetupDecision: 'run' | 'skip' | null
  createError: WorkspaceCreateErrorDisplay | null
  selectedRepoConnectionId: string | null
  selectedRepoSshStatus: SshConnectionStatus | null
  selectedRepoRequiresConnection: boolean
  selectedRepoConnectInProgress: boolean
  onConnectSelectedRepo: () => Promise<void>
  branchesEnabled?: boolean
  setupControlsEnabled?: boolean
  canUseSparseCheckout: boolean
  sparsePresets: SparsePreset[]
  sparseSelectedPresetId: string | null
  sparseSelectedPresetName?: string | null
  onSparseSelectPreset: (preset: SparsePreset | null) => void
  sparseControlsEnabled?: boolean
  onAddProjectOverride?: () => void
  onAddProjectEntryRequest?: (request: AddRepoDialogEntryRequest) => void
  onNestedDialogOpenChange?: (open: boolean) => void
  onManageProjects?: (repoId: string | null) => void
  onManageHosts?: () => void
}
