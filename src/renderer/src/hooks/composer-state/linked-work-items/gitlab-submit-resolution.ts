import type { GitLabMrStartPoint } from '../../../../../shared/worktree/types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { requestGitLabMrStartPoint } from '@/lib/source-control/review/gitlab-mr-start-point'
import { reviewStartPointErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ComposerModel } from '../composer-model'
import type {
  PendingSmartGitHubSubmitResolution,
  SmartSourceSelection
} from './source-selection-decisions'

type GitLabSmartSelection = Extract<SmartSourceSelection, { kind: 'gitlab-mr' }>

/**
 * A linked GitLab MR must start from its source branch. Tasks-page creates carry no start point,
 * so resolve it here instead of silently creating from the default branch.
 */
export async function resolveGitLabMrSubmitStartPoint(args: {
  linkedWorkItem: LinkedWorkItemSummary
  selection: SmartSourceSelection | null
  selectedRepo: Repo | null | undefined
  selectedRepoIsGit: boolean
  isProjectGroupTarget: boolean
  baseBranch: string | undefined
  smartSourceSelectionRef: RefObject<SmartSourceSelection | null>
}): Promise<{
  resolution: Exclude<PendingSmartGitHubSubmitResolution, { kind: 'none' }>
  startPoint: GitLabMrStartPoint
  selection: SmartSourceSelection
} | null> {
  const { linkedWorkItem, selectedRepo } = args
  if (
    args.isProjectGroupTarget ||
    !selectedRepo ||
    !args.selectedRepoIsGit ||
    linkedWorkItem.provider !== 'gitlab' ||
    linkedWorkItem.type !== 'mr'
  ) {
    return null
  }
  const selection =
    args.selection?.kind === 'gitlab-mr' &&
    args.selection.repoId === selectedRepo.id &&
    args.selection.item.number === linkedWorkItem.number
      ? args.selection
      : null
  // A base the person picked by hand wins; only an unseeded MR link needs resolving.
  if (!selection && args.baseBranch) {
    return null
  }
  // A null-to-null comparison cannot see a base change, so an unseeded submit claims the ref.
  const guardSelection: SmartSourceSelection = selection ?? { kind: 'gitlab-mr-submit' }
  if (!selection) {
    args.smartSourceSelectionRef.current = guardSelection
  }
  let startPoint: GitLabMrStartPoint
  try {
    startPoint =
      selection?.resolved ??
      (await (selection?.pending ??
        requestGitLabMrStartPointOrThrow(selectedRepo, linkedWorkItem.number, selection)))
  } catch (error) {
    if (args.smartSourceSelectionRef.current === guardSelection && !selection) {
      args.smartSourceSelectionRef.current = null
    }
    throw error
  }
  if (selection) {
    selection.resolved = startPoint
  }
  const titleName = getLinkedWorkItemWorkspaceName(linkedWorkItem)
  return {
    startPoint,
    selection: guardSelection,
    resolution: {
      kind: 'pr-start-point',
      workspaceName: titleName?.seedName ?? linkedWorkItem.title,
      displayName: titleName?.displayName ?? linkedWorkItem.title,
      linkedWorkItem,
      linkedIssueNumber: null,
      linkedPR: null,
      baseBranch: startPoint.baseBranch,
      ...(startPoint.compareBaseRef ? { compareBaseRef: startPoint.compareBaseRef } : {}),
      ...(startPoint.pushTarget ? { pushTarget: startPoint.pushTarget } : {}),
      ...(startPoint.branchNameOverride
        ? { branchNameOverride: startPoint.branchNameOverride }
        : {})
    }
  }
}

export async function requestGitLabMrStartPointOrThrow(
  repo: Repo,
  mrIid: number,
  selection: GitLabSmartSelection | null
): Promise<GitLabMrStartPoint> {
  const item = selection?.item
  const result = await requestGitLabMrStartPoint({
    repoId: repo.id,
    mrIid,
    target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo)),
    wakeWslDistro: true,
    sourceBranch: item?.branchName,
    targetBranch: item?.baseRefName,
    isCrossRepository: item?.isCrossRepository
  })
  if ('error' in result) {
    throw new Error(reviewStartPointErrorText(result))
  }
  return result
}

export function applyGitLabMrStartPoint(
  startPoint: GitLabMrStartPoint,
  setters: Pick<
    ComposerModel,
    | 'branchAutoNameRef'
    | 'setBaseBranch'
    | 'setBaseBranchNamesWorkspace'
    | 'setBranchNameOverride'
    | 'setBranchNameOverridePreservesNameEdits'
    | 'setCompareBaseRef'
    | 'setPushTarget'
    | 'setStartFromResetHint'
  >
): void {
  setters.setBaseBranch(startPoint.baseBranch)
  setters.setBaseBranchNamesWorkspace(true)
  setters.setCompareBaseRef(startPoint.compareBaseRef)
  setters.setPushTarget(startPoint.pushTarget)
  setters.setBranchNameOverride(startPoint.branchNameOverride)
  setters.setBranchNameOverridePreservesNameEdits(Boolean(startPoint.branchNameOverride))
  setters.branchAutoNameRef.current = ''
  setters.setStartFromResetHint(null)
}

type GitLabSubmitInput = Pick<
  ComposerModel,
  | 'baseBranch'
  | 'isProjectGroupTarget'
  | 'linkedWorkItem'
  | 'selectedRepo'
  | 'selectedRepoIsGit'
  | 'smartSourceSelectionRef'
> &
  Parameters<typeof applyGitLabMrStartPoint>[1]

export async function resolveAndApplyGitLabMrSubmit(
  input: GitLabSubmitInput,
  selection: SmartSourceSelection | null
): Promise<PendingSmartGitHubSubmitResolution | null> {
  if (!input.linkedWorkItem) {
    return null
  }
  let resolved: Awaited<ReturnType<typeof resolveGitLabMrSubmitStartPoint>>
  try {
    resolved = await resolveGitLabMrSubmitStartPoint({
      linkedWorkItem: input.linkedWorkItem,
      selection,
      selectedRepo: input.selectedRepo,
      selectedRepoIsGit: input.selectedRepoIsGit,
      isProjectGroupTarget: input.isProjectGroupTarget,
      baseBranch: input.baseBranch,
      smartSourceSelectionRef: input.smartSourceSelectionRef
    })
  } catch (error) {
    // Offline, off VPN or no glab: keep the old default-branch create, but say why.
    toast.warning(
      translate(
        'auto.hooks.useComposerState.8c41e7d2a9',
        'Could not start from the MR source branch ({{reason}}). Creating from the default branch; pick a base branch to change this.',
        { reason: error instanceof Error ? error.message : String(error) }
      )
    )
    return { kind: 'none' }
  }
  if (!resolved) {
    return null
  }
  // This submit captured composer state before the lookup; a base or source change since then makes it stale.
  if (input.smartSourceSelectionRef.current !== resolved.selection) {
    throw new Error(
      translate(
        'auto.hooks.useComposerState.3b9e61f0c4',
        'The workspace source changed while Orca was looking up the MR. Press Create again to use your latest choice.'
      )
    )
  }
  applyGitLabMrStartPoint(resolved.startPoint, input)
  if (resolved.selection.kind === 'gitlab-mr-submit') {
    input.smartSourceSelectionRef.current = null
  }
  return resolved.resolution
}
