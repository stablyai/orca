import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { currentStartPage, findStartPage } from '@/store/slices/ui/start-page-state'
import { getSelectedNewWorkspaceProjectOptionId } from '@/lib/workspace/creation/new-workspace-project-options'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '#shared/execution-host/execution-host'
import type { ComposerGroups } from '../composer-groups'

/** Create stopped for want of a Run/Skip setup choice: brings that choice into view, or says why nothing was made. */
export function useSetupChoiceStop(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'initialTargetState' | 'runtimeTargetSelection'
  >,
  setAdvancedOpen: (open: boolean) => void
) {
  const { draftScopeKey, isInFront, isSubmissionCancelled } = groups.composerTargetStore
  const { selectedProjectGroup } = groups.initialTargetState
  const {
    projectOptions,
    repoId,
    selectedProjectHostSetupId,
    selectedProjectId,
    selectedRepo,
    selectedRepoExecutionHostId
  } = groups.runtimeTargetSelection

  // A pending request (non-zero) opens Advanced and brings the Run/Skip choice into view once; the
  // choice clears it after revealing so a later remount (project switch) cannot replay it.
  const [setupChoiceRevealRequest, setSetupChoiceRevealRequest] = useState(0)
  const target = JSON.stringify(
    selectedProjectGroup
      ? ['group', getRepoExecutionHostId(selectedProjectGroup), selectedProjectGroup.id]
      : [
          'repo',
          selectedRepoExecutionHostId,
          selectedRepo && getRepoSshConnectionId(selectedRepo),
          repoId
        ]
  )
  const readSelectedTarget = useLatestHandler(() => target)
  const targetOptionId = getSelectedNewWorkspaceProjectOptionId(
    projectOptions,
    selectedProjectId,
    selectedProjectHostSetupId,
    selectedRepoExecutionHostId
  )
  const targetName =
    projectOptions.find(({ id }) => id === targetOptionId)?.displayName ?? selectedRepo?.displayName
  // Create can ask late: a hidden page waits until it shows, and another target drops the question.
  const isShown = useAppStateViewActive()
  const [revealTarget, setRevealTarget] = useState<string | null>(null)
  const [hasStoppedForSetup, setHasStoppedForSetup] = useState(false)
  if (revealTarget !== null && isShown) {
    setRevealTarget(null)
    if (revealTarget === target) {
      setAdvancedOpen(true)
      setSetupChoiceRevealRequest(setupChoiceRevealRequest + 1)
    }
  }
  /** Create stops here for want of a Run/Skip choice; a form that can't show it says so, unless something else does. */
  const stopForSetupChoice = useCallback(
    (isHandedOff = false): void => {
      setRevealTarget(target)
      setHasStoppedForSetup(true)
      if (isHandedOff || isSubmissionCancelled()) {
        return
      }
      if (isInFront?.() !== false) {
        if (readSelectedTarget() !== target) {
          toast.message(
            translate(
              'auto.lib.composerCreateHandoff.needsSetupChoice',
              'No workspace was made for {{project}}. Pick it again and choose whether to run its setup.',
              { project: targetName }
            )
          )
        }
        return
      }
      const page = draftScopeKey && findStartPage(useAppStore.getState().startPages, draftScopeKey)
      // A group's written draft gets its own notice, with Reopen.
      if (!selectedProjectGroup || !page || currentStartPage(page).draft.text === '') {
        toast.message(
          translate(
            'auto.lib.composerCreateHandoff.needsInput',
            'Worktree was not created because it needs more input.'
          )
        )
      }
    },
    [
      draftScopeKey,
      isInFront,
      isSubmissionCancelled,
      readSelectedTarget,
      selectedProjectGroup,
      target,
      targetName
    ]
  )
  const clearSetupChoiceReveal = useCallback(() => setSetupChoiceRevealRequest(0), [])

  return {
    setupChoiceRevealRequest,
    stopForSetupChoice,
    hasStoppedForSetup,
    clearSetupChoiceReveal
  }
}
