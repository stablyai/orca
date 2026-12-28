import type {
  DropdownActionKind,
  DropdownEntry
} from '../../../../../../shared/source-control/dropdown/source-control-dropdown-item-types'
import type {
  PrimaryAction,
  RemoteOpKind
} from '@/lib/source-control/actions/source-control-primary-action-types'
import type { SourceControlPushRecovery } from '../sync/push-recovery'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'

export type CreatePrIntentNotice = {
  message: string
  tone: 'muted' | 'destructive'
  action?: 'settings'
}

export type CommitReadiness = {
  stagedCount: number
  hasPartiallyStagedChanges: boolean
  hasUnresolvedConflicts: boolean
}

export type CommitAreaProgress = {
  isStaging: boolean
  isCommitting: boolean
  isCreatingPr: boolean
  isCreatePrIntentInFlight: boolean
  isRemoteOperationActive: boolean
  inFlightRemoteOpKind: RemoteOpKind | null
}

export type CommitMessageGenerator = {
  enabled: boolean
  agentConfigured: boolean
  isGenerating: boolean
  start: () => void
  cancel: () => void
}

export type FailureFix = {
  prompt: string | null
  isLaunching: boolean
  launch: (promptOverride?: string) => Promise<boolean> | boolean
}

/** Where an agent that fixes a failure opens, and the saved recipe it starts from. */
export type RecoveryAgent = {
  enabled: boolean
  worktreeId: string | null
  groupId: string | null
  connectionId?: string | null
  repoId?: string | null
  launchPlatform?: NodeJS.Platform
  getRecipe: (actionId: SourceControlLaunchActionId) => SourceControlActionRecipe
  saveDefault: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => void | Promise<void>
}

export type CommitNoticesProps = {
  commitError: string | null
  commitFailureFix: FailureFix
  pushRecovery: SourceControlPushRecovery | null
  pushFailureFix: FailureFix
  recoveryAgent: RecoveryAgent
  openAiSettings: () => void
  remoteActionError: string | null
  createPrIntentNotice: CreatePrIntentNotice | null
  generateError: string | null
}

export type CommitAreaProps = {
  showComposer: boolean
  commitMessage: string
  onCommitMessageChange: (message: string) => void
  readiness: CommitReadiness
  progress: CommitAreaProgress
  generator: CommitMessageGenerator
  primaryAction: PrimaryAction
  onPrimaryAction: () => void
  dropdownItems: DropdownEntry[]
  onDropdownAction: (kind: DropdownActionKind) => void
  // Next step for whitespace-twin divergence, shown under the action.
  divergedTwinsNotice: string | null
  notices: CommitNoticesProps
}
