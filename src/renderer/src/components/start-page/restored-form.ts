import type {
  ComposerFilled,
  ComposerSnapshotSource
} from '@/hooks/composer-state/composer-choices'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { useAppStore } from '@/store/index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { ComposerModalData, RestoredForm } from '../new-workspace/composer/composer-modal-data'

/** The PR without its branches: they were found on one project copy, and another can hold a namesake. */
function asLink(item: GitHubWorkItem): GitHubWorkItem {
  return { ...item, branchName: undefined, baseRefName: undefined, isCrossRepository: undefined }
}

/** What Reopen brings back beside the opening data, as it was when Create was pressed. */
export function readRestoredForm({
  cardProps,
  form,
  filled,
  agent
}: {
  cardProps: ComposerCardProps
  form: ComposerSnapshotSource
  filled: ComposerFilled
  agent: Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
}): RestoredForm {
  const { baseBranch, defaultSetupDecision, linkedWorkItem, note, setupDecision } = cardProps
  const { baseBranchStartPoint, choices, repoRow } = form
  // On another copy its number can be another repository's PR.
  const pullRequest =
    filled.pullRequest?.repoId === cardProps.repoId && filled.pullRequestRow === repoRow
      ? filled.pullRequest
      : null
  const isReview = linkedWorkItem?.type === 'pr' || linkedWorkItem?.type === 'mr'
  const pickedBranch = baseBranchStartPoint === 'chosen' || choices.branchIntent !== undefined
  // Create looks a review's branches up again, on the copy it runs on.
  const ownsBranch = pickedBranch || !isReview
  return {
    recovery: { ...agent, note },
    ...(pullRequest ? { initialGitHubWorkItem: asLink(pullRequest) } : {}),
    ...(baseBranch && ownsBranch && baseBranchStartPoint !== 'parent-branch'
      ? { initialBaseBranch: baseBranch, initialBaseBranchStartPoint: baseBranchStartPoint }
      : {}),
    choices: {
      ...filled.autoFills,
      namesBranch: choices.namesBranch,
      pullRequestRow: repoRow,
      ...(setupDecision && setupDecision !== defaultSetupDecision
        ? { setupDecision, setupDecisionRow: repoRow }
        : {}),
      ...(ownsBranch
        ? {
            branchNameOverride: choices.branchNameOverride,
            branchNameOverridePreservesNameEdits: choices.branchNameOverridePreservesNameEdits,
            branchIntent: choices.branchIntent,
            reuseEligibleBranch: choices.reuseEligibleBranch,
            reuseSelectedBranch: choices.reuseSelectedBranch
          }
        : {})
    },
    repoRow
  }
}

/** For Reopen's opening data. A form that opens on another project copy gets only the note and the agent. */
export function restoredFormFor(
  restored: RestoredForm,
  repoId: string | undefined,
  namesHost: boolean
): { restored: RestoredForm } {
  const copies = useAppStore.getState().repos.filter((repo) => repo.id === repoId)
  const opensOnSameCopy =
    copies.some((repo) => getRepoRowIdentity(repo) === restored.repoRow) &&
    (namesHost || copies.length === 1)
  return { restored: opensOnSameCopy ? restored : { recovery: restored.recovery } }
}
