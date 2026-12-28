import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { CreateWorktreeArgs } from '#shared/worktree/create-types'
import type { GitPushTarget, Worktree } from '#shared/worktree/types'
import {
  getWorktreeHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreeById
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { ComposerGroups } from './composer-groups'
import type { BaseBranchStartPoint } from './workspace-target/composer-target-store'

/** What a form can say about itself beyond its opening data, so a saved draft reopens as it was. */
export type ComposerChoices = {
  note?: string
  setupDecision?: 'run' | 'skip'
  /** The project copy (`getRepoRowIdentity`) that answer is for. */
  setupDecisionRow?: string
  pullRequestPick?: PullRequestPick
  sparse?: { presetId: string; directories: string }
  compareBaseRef?: string
  branchNameOverride?: string
  branchNameOverridePreservesNameEdits?: boolean
  branchIntent?: CreateWorktreeArgs['branchIntent']
  /** The branch list named the workspace, so a name with a slash names its branch too. */
  namesBranch?: boolean
  reuseEligibleBranch?: string
  reuseSelectedBranch?: boolean
  pushTarget?: GitPushTarget
  forkPushWarning?: string
} & ComposerAutoFills

/** Where the PR was picked; its number and branches can mean something else on another project copy. */
type PullRequestPick = {
  /** `getRepoRowIdentity` of that copy; absent while its computer had not answered. */
  row?: string
  /** After Reopen: Create looks the PR up on that copy alone, also from a saved draft. */
  onlyThere?: boolean
}

type ComposerAutoFills = {
  /** The name still is the one its source gave it. */
  autoName?: boolean
  autoNote?: boolean
  branchAutoName?: string
}

/** The form as it is now; the opening data it can be written as comes beside its choices. */
export type ComposerSnapshotSource = {
  choices: ComposerChoices
  baseBranchStartPoint: BaseBranchStartPoint | undefined
  parentWorktreeId: string | null
  ephemeralVmRecipeId: string | null
  taskSourceContext: TaskSourceContext | null
  /** `getRepoRowIdentity` of the selected project copy. */
  repoRow: string | undefined
}

/** Refs, so only for an effect or event: each changes together with state the choices hold. */
export type ComposerFilled = {
  autoFills: ComposerAutoFills
  /** The picked PR, whose start point Create looks up again. */
  pullRequest: GitHubWorkItem | null
  pullRequestPick: PullRequestPick | undefined
}

export function composerSnapshotSource(
  groups: Pick<
    ComposerGroups,
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'sparseCheckout'
    | 'groupSetup'
    | 'setupScript'
  >
): ComposerSnapshotSource {
  const {
    isProjectGroupTarget,
    selectedRepo,
    unlistedEphemeralVmRecipeId,
    selectedEphemeralVmRecipeId
  } = groups.runtimeTargetSelection
  const { note, taskSourceContext } = groups.sourceContextState
  const { keptChoice } = groups.setupScript
  const { selectedPresetId, request } = groups.sparseCheckout
  const identity = groups.workspaceIdentityState
  const decision = isProjectGroupTarget ? groups.groupSetup.decision : keptChoice?.decision
  return {
    choices: {
      note: note || undefined,
      setupDecision: decision ?? undefined,
      setupDecisionRow: isProjectGroupTarget ? undefined : keptChoice?.rowKey,
      sparse:
        selectedPresetId && request
          ? { presetId: selectedPresetId, directories: request.directories.join('\n') }
          : undefined,
      compareBaseRef: identity.compareBaseRef,
      branchNameOverride: identity.branchNameOverride,
      branchNameOverridePreservesNameEdits:
        identity.branchNameOverridePreservesNameEdits || undefined,
      branchIntent: identity.branchIntent,
      namesBranch: identity.branchListNamesBranch || undefined,
      reuseEligibleBranch: identity.reuseEligibleBranch ?? undefined,
      reuseSelectedBranch: identity.reuseSelectedBranch || undefined,
      pushTarget: identity.pushTarget,
      forkPushWarning: identity.forkPushWarning ?? undefined
    },
    baseBranchStartPoint: identity.parentBranchPrefill
      ? 'parent-branch'
      : identity.baseBranchNamesWorkspace
        ? undefined
        : 'chosen',
    parentWorktreeId: identity.chosenParentWorktreeId,
    ephemeralVmRecipeId: selectedEphemeralVmRecipeId ?? unlistedEphemeralVmRecipeId,
    taskSourceContext,
    repoRow: selectedRepo && getRepoRowIdentity(selectedRepo)
  }
}

export function readComposerFilled(
  groups: Pick<ComposerGroups, 'asyncComposerState' | 'sourceContextState'>
): ComposerFilled {
  const { branchAutoNameRef, lastAutoNameRef, lastAutoNoteRef, smartSourceSelectionRef } =
    groups.asyncComposerState
  const { name, note } = groups.sourceContextState
  const source = smartSourceSelectionRef.current
  return {
    autoFills: {
      autoName: (name !== '' && name === lastAutoNameRef.current) || undefined,
      autoNote: (note !== '' && note === lastAutoNoteRef.current) || undefined,
      branchAutoName: branchAutoNameRef.current || undefined
    },
    pullRequest: source?.kind === 'github-pr' ? withoutListDetails(source.item) : null,
    pullRequestPick:
      source?.kind === 'github-pr'
        ? { row: source.pickedRow, onlyThere: source.onlyOnPickedRow || undefined }
        : undefined
  }
}

/** Reviewers, checks and avatars belong to the task list; a create needs the PR and its branches. */
function withoutListDetails(item: GitHubWorkItem): GitHubWorkItem {
  return {
    id: item.id,
    type: item.type,
    number: item.number,
    title: item.title,
    state: item.state,
    url: item.url,
    labels: [],
    updatedAt: item.updatedAt,
    author: item.author,
    repoId: item.repoId,
    branchName: item.branchName,
    baseRefName: item.baseRefName,
    isCrossRepository: item.isCrossRepository
  }
}

/** A saved parent can be gone by the time its draft is opened. */
export function isListedParentWorkspace(
  worktreesByRepo: Readonly<Record<string, Worktree[]>>,
  parentId: string
): boolean {
  const parent = isWorktreeHostIdentity(parentId)
    ? getIndexedAllWorktrees(worktreesByRepo).find(
        (row) => getWorktreeHostIdentity(row) === parentId
      )
    : getIndexedWorktreeById(worktreesByRepo, parentId)
  return parent !== undefined && !parent.isArchived
}
