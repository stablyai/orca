import type { ComposerHostPairing } from '@/lib/workspace/creation/composer-host-pairing'
import type { AgentPickerDraft } from '#shared/agent-launch/picker/agent-launch-picker'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import type { DirectWorkItemSetupRequest } from '@/lib/workspace/creation/work-item/direct-work-item-setup'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { getLinearLinkedWorkItemBranchName } from '@/lib/work-items/linear/linear-linked-work-item'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../shared/workspace/creation/workspace-source'
import type { WorkspaceStatus } from '../../../../../shared/worktree/types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import type { BaseBranchStartPoint } from '@/hooks/composer-state/workspace-target/composer-target-store'
import type { ComposerChoices } from '@/hooks/composer-state/composer-choices'
import type { StartPageContactPick } from '@/lib/workspace/creation/start-page-contact-pick'
import type { SavedMemberBranches } from '@/lib/workspace/creation/composer-member-base-branches-draft'
import type { quickWorkspacePickerInputs } from '@/lib/workspace/creation/quick-workspace-agent-selection'

/** A picked agent as a draft keeps it: what its launch needs, without the menu it was picked from. */
export type ComposerAgentPick = {
  agent: TuiAgent | null
  surface?: AgentLaunchSurface
  /** The owner of the launch inputs, even while the form is waiting for its project. */
  target?: {
    projectId: string | null
    hostId?: string
    repoId?: string
    pairing?: ComposerHostPairing
  }
  draft?: AgentPickerDraft
  launch?: ReturnType<typeof quickWorkspacePickerInputs>
}

export type ComposerModalData = {
  restoreBrowserFocus?: boolean
  directSetup?: DirectWorkItemSetupRequest
  prefilledName?: string
  /** Unified sidebar only: the task typed for the agent. */
  initialPrompt?: string
  /** Unified sidebar only: opens as a new workspace, whatever the project has. */
  startsWorkspace?: boolean
  /** An explicit chat shortcut starts without a project. */
  startInChat?: boolean
  /** Unified sidebar only: generic New / Cmd+N may reopen any unsent draft while defaulting fresh pages to a workspace. */
  reopenAnyDraft?: boolean
  /** A create failed after its form had closed, so this one brings it back. */
  reopened?: boolean
  /** A draft's own choices, for when it is opened again. */
  resumed?: {
    places: Readonly<Record<string, string | null>>
    command: string
    projectless: boolean
    /** The host picked for when there is no project. */
    projectlessHostId?: ExecutionHostId
    projectlessPairing?: ComposerHostPairing
    /** The bot or group it was written to, in place of a project and an agent. */
    contact?: StartPageContactPick
    choices?: ComposerChoices
    /** Absent while the default agent was good enough. */
    agent?: ComposerAgentPick
    /** Reopen only, never in a draft: the form was using this agent moments ago. */
    agentWasInUse?: boolean
    members?: SavedMemberBranches
    /** The name the page opened with, which nobody typed. */
    openedName?: string
  }
  /** Shortcodes in `prefilledName` the user typed before the emoji dataset loaded. */
  prefilledNameShortcodes?: PendingWorkspaceEmojiShortcodes
  initialRepoId?: string
  initialEphemeralVmRecipeId?: string
  initialProjectGroupId?: string
  linkedWorkItem?: LinkedWorkItemSummary | null
  initialGitHubWorkItem?: GitHubWorkItem | null
  taskSourceContext?: TaskSourceContext | null
  initialWorkspaceTarget?: WorkspaceCreationTargetHint | null
  /** Fix the project (and host) in project windows so created workspaces always belong to this window. */
  lockProject?: boolean
  initialBaseBranch?: string
  /** The base is only the checkout start point, never a branch picked to name the workspace. */
  initialBaseBranchStartPoint?: BaseBranchStartPoint
  initialParentWorktreeId?: string
  initialWorkspaceStatus?: WorkspaceStatus
  enableIssueAutomation?: boolean
  /** Creation-surface telemetry; each opener supplies it, otherwise use unknown. */
  telemetrySource?: WorkspaceCreateTelemetrySource
  contextualTourSource?: string
  setupGuideTourRequestId?: string
}

/** The user already filled this form once: a create failed and Reopen brought it back. */
export function isReopenedCreate(modalData: ComposerModalData): boolean {
  return modalData.reopened === true
}

/** The sidebar's project buttons name a repo or a folder group. Generic New may also carry a repo. */
export function isSidebarProjectStart(data: ComposerModalData): boolean {
  if (
    data.telemetrySource !== 'sidebar' ||
    data.reopenAnyDraft ||
    data.resumed ||
    isReopenedCreate(data)
  ) {
    return false
  }
  if (data.initialRepoId) {
    return data.startsWorkspace === true
  }
  return data.startsWorkspace === undefined && Boolean(data.initialProjectGroupId)
}

/** The opener asked for a new workspace: an issue, a lane, a parent. */
export function asksForNewWorkspace(modalData: ComposerModalData): boolean {
  if (modalData.resumed?.choices) {
    // What its form was filled with since says nothing about the opener.
    return modalData.startsWorkspace === true
  }
  return Boolean(
    isReopenedCreate(modalData) ||
    modalData.startsWorkspace ||
    modalData.linkedWorkItem ||
    modalData.initialGitHubWorkItem ||
    modalData.prefilledName ||
    modalData.initialBaseBranch ||
    modalData.initialParentWorktreeId ||
    modalData.initialWorkspaceStatus ||
    modalData.initialEphemeralVmRecipeId
  )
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
    cardProps.note.trim() !== '' ||
    // A Linear issue brings its own branch name.
    ![undefined, '', getLinearLinkedWorkItemBranchName(modalData.linkedWorkItem)].includes(
      cardProps.branchNameOverride?.trim()
    ) ||
    (cardProps.linkedWorkItem?.url ?? null) !== (modalData.linkedWorkItem?.url ?? null) ||
    // A linked item is compared above; what is left is a picked branch.
    (cardProps.smartNameSelection !== null && !cardProps.linkedWorkItem) ||
    (cardProps.setupDecision ?? null) !== (cardProps.defaultSetupDecision ?? null) ||
    Boolean(cardProps.sparseSelectedPresetId) ||
    Boolean(pickerDraft?.pendingArguments?.trim() || pickerDraft?.arguments?.trim())
  )
}
