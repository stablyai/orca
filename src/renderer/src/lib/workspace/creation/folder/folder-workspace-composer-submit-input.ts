import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { AgentStartupSettings } from '../../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { AgentLaunchInputViews } from '../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { LaunchSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'

import type { FolderWorkspaceCreateInput } from '../../../../../../shared/folder-workspaces/folder-workspace-create'
import type { FolderWorkspaceCreationOutcome } from '@/store/repos/repo-state'

export type SubmitFolderWorkspaceCreateParams = {
  setupSupported?: boolean
  setupApproval?: Pick<
    FolderWorkspaceCreateInput,
    'setupDecision' | 'approvedSetupHash' | 'approvedSetupHashes'
  >
  isCancelled?: () => boolean
  /** False once the user left the start page: the folder is then made ready without opening it. */
  isInFront?: () => boolean
  /** Set by the start page, which keeps the task until the agent has it: `onOpenChange` or `onUnsent` follows. */
  onSending?: () => void
  onUnsent?: () => void
  projectGroup: ProjectGroup
  name: string
  lastAutoName: string
  linkedWorkItem: LinkedWorkItemSummary | null
  linkedTaskSourceContext?: TaskSourceContext | null
  note: string
  /** `note` is a prompt typed for the agent: it is sent, and a linked item adds no unsent draft. */
  noteIsPrompt?: boolean
  /** Kept as the workspace's own note, as a git workspace keeps its. */
  comment?: string
  /** Images sent with that prompt, for a launch that opens a chat. */
  promptImages?: WorktreeCreationRequest['promptImages']
  quickAgent: TuiAgent | null
  launchChoice?: AgentLaunchChoice
  legacyLaunchInputs?: AgentLaunchInputViews
  launchInputs?: AgentLaunchInputViews
  sessionOptions?: Record<string, string>
  chatSessionOptions?: Readonly<Record<string, string>>
  autoRenameBranchFromWork: boolean | undefined
  settings?: AgentStartupSettings
  agentCmdOverrides: Record<string, string> | undefined
  agentArgs?: string | null
  agentEnv?: Record<string, string>
  terminalWindowsShell?: string | null
  isRemote?: boolean
  launchSource?: LaunchSource
  runtimeEnvironmentId?: string | null
  createFolderWorkspace: (
    input: FolderWorkspaceCreateInput
  ) => Promise<FolderWorkspaceCreationOutcome | null>
  onOpenChange: (open: boolean, options?: { preserveDraft: boolean }) => void
}
