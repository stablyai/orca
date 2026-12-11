import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { DirectWorkItemSetupRequest } from '@/lib/workspace/creation/work-item/direct-work-item-setup'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../shared/workspace/creation/workspace-source'
import type { WorkspaceStatus } from '../../../../../shared/worktree/types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'

export type ComposerModalData = {
  recovery?: {
    note: string
    agent: TuiAgent | null
    surface?: AgentLaunchSurface
    draft?: AgentPickerDraft
    entry?: AgentPickerEntry
    contextKey?: string
  }
  directSetup?: DirectWorkItemSetupRequest
  prefilledName?: string
  initialRepoId?: string
  initialEphemeralVmRecipeId?: string
  /** Orca Cloud: a GitHub repository with no clone here, picked again (Back to draft). */
  initialCloudGitHubRepo?: string
  /** Open the Project picker at its GitHub repositories (a refused clone's Choose another). */
  openCloudRepoPicker?: boolean
  initialProjectGroupId?: string
  linkedWorkItem?: LinkedWorkItemSummary | null
  initialGitHubWorkItem?: GitHubWorkItem | null
  taskSourceContext?: TaskSourceContext | null
  initialWorkspaceTarget?: WorkspaceCreationTargetHint | null
  initialBaseBranch?: string
  initialParentWorktreeId?: string
  initialWorkspaceStatus?: WorkspaceStatus
  enableIssueAutomation?: boolean
  /** Creation-surface telemetry; each opener supplies it, otherwise use unknown. */
  telemetrySource?: WorkspaceCreateTelemetrySource
  contextualTourSource?: string
  setupGuideTourRequestId?: string
  /** Orca Cloud setup finished on its page: submit without showing the dialog (falls back to it). */
  cloudAutoStart?: boolean
  /** The Create press's intent the auto-start may use, once (one press, one server create). */
  cloudCreateIntent?: string
}

export function hasComposerModalUnsavedDraft(
  cardProps: {
    name: string
    note: string
    branchNameOverride?: string
    linkedWorkItem?: LinkedWorkItemSummary | null
    smartNameSelection: unknown
    setupDecision?: 'run' | 'skip' | null
    defaultSetupDecision?: 'run' | 'skip' | null
    sparseSelectedPresetId?: string | null
  },
  modalData: ComposerModalData,
  pickerDraft?: AgentPickerDraft
): boolean {
  return (
    cardProps.name.trim() !== (modalData.prefilledName ?? '').trim() ||
    cardProps.note.trim() !== (modalData.recovery?.note ?? '').trim() ||
    Boolean(cardProps.branchNameOverride?.trim()) ||
    (cardProps.linkedWorkItem?.url ?? null) !== (modalData.linkedWorkItem?.url ?? null) ||
    cardProps.smartNameSelection !== null ||
    (cardProps.setupDecision ?? null) !== (cardProps.defaultSetupDecision ?? null) ||
    Boolean(cardProps.sparseSelectedPresetId) ||
    Boolean(pickerDraft?.pendingArguments?.trim() || pickerDraft?.arguments?.trim())
  )
}
