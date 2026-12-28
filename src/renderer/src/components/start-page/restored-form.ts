import type {
  ComposerFilled,
  ComposerSnapshotSource
} from '@/hooks/composer-state/composer-choices'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { useAppStore } from '@/store/index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { ComposerModalData, RestoredForm } from '../new-workspace/composer/composer-modal-data'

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
  // Another copy can hold another PR of that number or another branch of that name.
  const pullRequest =
    filled.pullRequest?.repoId === cardProps.repoId && filled.pullRequestPick?.row === repoRow
      ? filled.pullRequest
      : null
  const isReview = linkedWorkItem?.type === 'pr' || linkedWorkItem?.type === 'mr'
  const pickedBranch = baseBranchStartPoint === 'chosen' || choices.branchIntent !== undefined
  // Create looks a review's branches up again, on the copy it runs on.
  const ownsBranch = pickedBranch || !isReview
  return {
    recovery: { ...agent, note },
    ...(pullRequest ? { initialGitHubWorkItem: pullRequest } : {}),
    ...(baseBranch && ownsBranch && baseBranchStartPoint !== 'parent-branch'
      ? { initialBaseBranch: baseBranch, initialBaseBranchStartPoint: baseBranchStartPoint }
      : {}),
    choices: {
      ...filled.autoFills,
      namesBranch: choices.namesBranch,
      pullRequestPick: pullRequest ? { row: repoRow, onlyThere: true } : undefined,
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
