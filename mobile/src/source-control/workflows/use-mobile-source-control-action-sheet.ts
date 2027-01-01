import { useMemo } from 'react'
import { mobileCommitDropdownCopy } from './mobile-commit-dropdown-copy'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { buildMobileSourceControlActions } from './mobile-source-control-actions'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { SOURCE_CONTROL_ACTION_ICONS } from '../changes/mobile-source-control-screen-state'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import {
  buildMobileSourceControlDecisionInputs,
  resolveMobileRenamedBranchPushTarget,
  type MobileSourceControlReviewInputs
} from './mobile-source-control-primary-action'
import { displayedPushLease } from '#shared/git/remotes/git-upstream-status'
import { getMobileForcePushBlockedReason } from './mobile-source-control-review-copy'

export function useMobileSourceControlActionSheet(
  state: MobileSourceControlState,
  review: MobileSourceControlReviewInputs
): ActionSheetAction[] {
  const t = useMobileTranslation()
  const {
    primaryActionArgs,
    folderProject,
    status,
    rebaseBaseRef,
    upstreamKnown,
    busyAction,
    runActionSheetCommit,
    runActionSheetCommitSequence,
    runActionSheetCommitSync,
    runActionSheetGitSequence,
    runActionSheetGitSync,
    runActionSheetRebase,
    createPr,
    openBranchPicker,
    openHistory
  } = state

  const pushTarget = useMemo(
    () => resolveMobileRenamedBranchPushTarget({ ...primaryActionArgs, review }),
    [primaryActionArgs, review]
  )

  const pushLease = useMemo(
    () => displayedPushLease(status?.upstreamStatus),
    [status?.upstreamStatus]
  )

  return useMemo<ActionSheetAction[]>(
    () =>
      buildMobileSourceControlActions(
        {
          decision: buildMobileSourceControlDecisionInputs({ ...primaryActionArgs, review }),
          folderProject,
          conflictOperation: status?.conflictOperation,
          // Desktop rebases onto the effective base, not an upstream compare base.
          rebaseBaseRef,
          busyAction,
          // Create intent may publish or push before review creation.
          prAvailable: upstreamKnown,
          prHint: upstreamKnown ? undefined : mobileCommitDropdownCopy(t).checkingBranchStatus,
          forcePushBlockedReason: getMobileForcePushBlockedReason(review, t),
          handlers: {
            commit: () => void runActionSheetCommit(),
            commitPush: (forceWithLease) =>
              void runActionSheetCommitSequence('commit-push', [
                {
                  method: 'git.push',
                  params: { pushTarget, ...(forceWithLease ? { forceWithLease, pushLease } : {}) }
                }
              ]),
            commitSync: () => void runActionSheetCommitSync(pushTarget),
            push: () =>
              void runActionSheetGitSequence('push', [
                { method: 'git.push', params: { pushTarget } }
              ]),
            forcePush: () =>
              void runActionSheetGitSequence('force-push', [
                { method: 'git.push', params: { pushTarget, forceWithLease: true, pushLease } }
              ]),
            pull: () =>
              void runActionSheetGitSequence('pull', [
                { method: 'git.pull', params: { pushTarget } }
              ]),
            sync: () => void runActionSheetGitSync(pushTarget),
            fetch: () =>
              void runActionSheetGitSequence('fetch', [
                { method: 'git.fetch', params: { pushTarget } }
              ]),
            publish: () =>
              void runActionSheetGitSequence('publish', [
                { method: 'git.push', params: { pushTarget, publish: true } }
              ]),
            fastForward: () =>
              void runActionSheetGitSequence('fast-forward', [
                { method: 'git.fastForward', params: { pushTarget } }
              ]),
            rebase: () => void runActionSheetRebase(rebaseBaseRef),
            createPr: () => void createPr(false),
            pushAndCreatePr: () => void createPr(true),
            checkout: () => void openBranchPicker(),
            history: () => void openHistory()
          }
        },
        t
      )
        // The menu lists only what can run now, as iOS pull-down menus do.
        .filter((action) => !action.inapplicable)
        .map((action) => ({ ...action, icon: SOURCE_CONTROL_ACTION_ICONS[action.iconKey] })),
    [
      busyAction,
      createPr,
      folderProject,
      openBranchPicker,
      openHistory,
      primaryActionArgs,
      pushLease,
      pushTarget,
      rebaseBaseRef,
      review,
      runActionSheetCommit,
      runActionSheetCommitSequence,
      runActionSheetCommitSync,
      runActionSheetGitSequence,
      runActionSheetGitSync,
      runActionSheetRebase,
      status?.conflictOperation,
      upstreamKnown,
      t
    ]
  )
}
