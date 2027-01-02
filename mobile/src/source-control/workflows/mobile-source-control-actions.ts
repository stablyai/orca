import type { Translate } from '../../i18n/mobile-i18n'

import { mobileCommitDropdownCopy } from './mobile-commit-dropdown-copy'
import { mobileRemoteDropdownCopy } from './mobile-remote-dropdown-copy'
import type { GitConflictOperation } from '#shared/git/status/git-status-types'
import { deriveDropdownActionContext } from '#shared/source-control/dropdown/source-control-dropdown-action-context'
import { buildCommitDropdownItems } from '#shared/source-control/dropdown/source-control-dropdown-commit-items'
import type { DropdownItem } from '#shared/source-control/dropdown/source-control-dropdown-item-types'
import { buildRemoteDropdownItems } from '#shared/source-control/dropdown/source-control-dropdown-remote-items'
import type {
  SourceControlCommitAreaPrimaryActionDecision,
  SourceControlPrimaryActionDecisionInputs
} from '#shared/source-control/decisions/source-control-primary-action-decision-types'

// String identifiers keep native lucide imports out of this module.
export type MobileSourceControlActionIcon =
  | 'commit'
  | 'push'
  | 'pull'
  | 'sync'
  | 'fetch'
  | 'publish'
  | 'rebase'
  | 'pr'
  | 'branch'
  | 'history'

type MobileSourceControlAction = {
  id: string
  label: string
  iconKey: MobileSourceControlActionIcon
  disabled?: boolean
  /** The action can't apply right now (nothing to push, no message), so the menu leaves it out. */
  inapplicable?: boolean
  hint?: string
  loading?: boolean
  skipAutoClose?: boolean
  closeBeforePress?: boolean
  onPress: () => void
}

type MobileSourceControlActionArgs = {
  // The commit area's facts in desktop's shape, so rows enable and read exactly as desktop's menu.
  decision: SourceControlPrimaryActionDecisionInputs
  folderProject: boolean
  conflictOperation?: GitConflictOperation
  rebaseBaseRef: string | null
  busyAction: string | null
  prAvailable: boolean
  prHint?: string
  forcePushBlockedReason?: string
  handlers: {
    commit: () => void
    commitPush: (forceWithLease: boolean) => void
    commitSync: () => void
    push: () => void
    forcePush: () => void
    pull: () => void
    sync: () => void
    fetch: () => void
    publish: () => void
    fastForward: () => void
    rebase: () => void
    createPr: () => void
    pushAndCreatePr: () => void
    checkout: () => void
    history: () => void
  }
}

export function buildMobileSourceControlActions(
  args: MobileSourceControlActionArgs,
  t: Translate
): MobileSourceControlAction[] {
  if (args.folderProject) {
    return []
  }
  const { handlers } = args
  const ctx = deriveDropdownActionContext({
    ...args.decision,
    conflictOperation: args.conflictOperation,
    rebaseBaseRef: args.rebaseBaseRef
  })
  const { commit, commitPush, commitSync } = buildCommitDropdownItems(
    ctx,
    mobileCommitDropdownCopy(t)
  )
  const { push, forcePush, pull, fastForward, sync, rebase, fetch, publish } =
    buildRemoteDropdownItems(ctx, mobileRemoteDropdownCopy(t))
  const busy = args.busyAction !== null
  const blockForce = (item: DropdownItem): DropdownItem =>
    args.forcePushBlockedReason
      ? { ...item, disabled: true, title: args.forcePushBlockedReason, status: undefined }
      : item
  const row = (
    item: DropdownItem,
    iconKey: MobileSourceControlActionIcon,
    actionId: string,
    onPress: () => void
  ): MobileSourceControlAction => ({
    id: actionId,
    label: item.label,
    iconKey,
    disabled: busy || item.disabled,
    // Force push stays, last and red; when it is blocked, one line says why. The rest show only when they apply.
    // Rows disabled only because something is running stay, greyed, so the menu keeps its shape.
    // Before the first commit there is nothing to explain, so force push goes too.
    inapplicable:
      item.kind === 'force_push' ? ctx.publishBlockedByNoCommits : !busy && item.disabled,
    hint: item.disabled && item.kind === 'force_push' ? item.title : undefined,
    loading: args.busyAction === actionId,
    skipAutoClose: true,
    // Its confirm presents only after the menu has closed.
    closeBeforePress:
      item.kind === 'force_push' || (item.kind === 'commit_push' && ctx.shouldForcePushWithLease),
    onPress
  })

  return [
    row(commit, 'commit', 'commit', handlers.commit),
    row(
      ctx.shouldForcePushWithLease ? blockForce(commitPush) : commitPush,
      'push',
      'commit-push',
      () => handlers.commitPush(ctx.shouldForcePushWithLease)
    ),
    row(commitSync, 'sync', 'commit-sync', handlers.commitSync),
    row(push, 'push', 'push', handlers.push),
    row(blockForce(forcePush), 'push', 'force-push', handlers.forcePush),
    {
      id: 'create-pr',
      label: t('sourceControl.actions.createPr', 'Create PR'),
      iconKey: 'pr',
      disabled: busy || !args.prAvailable,
      hint: args.prHint,
      loading: args.busyAction === 'create-pr',
      // The sheet presents only after this one has closed; iOS refuses a second modal mid-close.
      closeBeforePress: true,
      onPress: handlers.createPr
    },
    {
      id: 'push-create-pr',
      label: t('sourceControl.actions.pushAndCreatePr', 'Push & Create PR'),
      iconKey: 'pr',
      disabled: busy || push.disabled || !args.prAvailable,
      hint: args.prHint ?? (push.disabled ? push.title : undefined),
      loading: args.busyAction === 'push-create-pr',
      // The sheet presents only after this one has closed; iOS refuses a second modal mid-close.
      closeBeforePress: true,
      onPress: handlers.pushAndCreatePr
    },
    row(pull, 'pull', 'pull', handlers.pull),
    row(fastForward, 'pull', 'fast-forward', handlers.fastForward),
    row(sync, 'sync', 'sync', handlers.sync),
    row(rebase, 'branch', 'rebase', handlers.rebase),
    row(fetch, 'fetch', 'fetch', handlers.fetch),
    row(publish, 'publish', 'publish', handlers.publish),
    {
      id: 'checkout',
      label: t('sourceControl.actions.switchBranch', 'Switch branch'),
      iconKey: 'branch',
      disabled: busy,
      closeBeforePress: true,
      onPress: handlers.checkout
    },
    {
      id: 'history',
      label: t('sourceControl.actions.openCommits', 'Open commits'),
      iconKey: 'history',
      disabled: busy,
      onPress: handlers.history
    }
  ]
}

// The ⋯ menu's git actions, grouped; Create PR lives in the next-step bar and the PR tab.
const MENU_GROUPS: readonly (readonly string[])[] = [
  ['commit-push', 'commit-sync'],
  // Push and Publish stay here too: the bar shows the commit box while anything is uncommitted.
  ['push', 'publish', 'fetch', 'pull', 'fast-forward', 'sync', 'rebase'],
  ['checkout', 'history']
]

export function groupMobileSourceControlMenu<T extends { id: string }>(
  actions: readonly T[]
): { groups: T[][]; forcePush: T | null } {
  const byId = new Map(actions.map((action) => [action.id, action]))
  const groups = MENU_GROUPS.map((ids) =>
    ids.flatMap((id) => {
      const action = byId.get(id)
      return action ? [action] : []
    })
  ).filter((group) => group.length > 0)
  return { groups, forcePush: byId.get('force-push') ?? null }
}

/** The Changes ⋯ menu: the git actions that apply, Refresh, then the destructive ones last and red. */
export function buildChangesMenuGroups<T extends { id: string }>(
  git: { groups: T[][]; forcePush: T | null },
  extra: { refresh: T; abort: T | null; aiReview?: T | null }
): (T | (T & { destructive: true }))[][] {
  const destructive = [git.forcePush, extra.abort].flatMap((action) =>
    action ? [{ ...action, destructive: true as const }] : []
  )
  const tools = extra.aiReview ? [extra.refresh, extra.aiReview] : [extra.refresh]
  return [...git.groups, tools, ...(destructive.length > 0 ? [destructive] : [])]
}

export function getMobilePrimaryActionHint(
  decision: SourceControlCommitAreaPrimaryActionDecision,
  t: Translate
): string {
  switch (decision.titleIntent) {
    case 'commit_in_progress':
      return t('sourceControl.actions.committing', 'Commit in progress.')
    case 'force_push_in_progress':
      return t('sourceControl.actions.forcePushing', 'Force push in progress.')
    case 'action_in_progress':
    case 'remote_operation_in_progress':
      return t('sourceControl.actions.remoteOperationInProgress', 'Remote operation in progress.')
    case 'remote_operation_blocks_commit':
      return t(
        'sourceControl.actions.waitForRemoteOperation',
        'Try again once the remote operation finishes.'
      )
    case 'resolve_conflicts_before_commit':
      return t('sourceControl.actions.resolveConflicts', 'Resolve conflicts before committing.')
    case 'commit_staged_changes':
      return t('sourceControl.actions.commitStagedChanges', 'Commit staged changes.')
    case 'enter_commit_message':
      return t('sourceControl.actions.enterCommitMessage', 'Enter a commit message to commit.')
    case 'stage_all_changes':
      return t('sourceControl.actions.stageAllChanges', 'Stage all changes.')
    case 'stage_file_to_commit':
      return t('sourceControl.actions.stageFileToCommit', 'Stage at least one file to commit.')
    case 'checkout_branch_before_publish':
      return t(
        'sourceControl.actions.checkoutBeforePublish',
        'Check out a branch before publishing commits.'
      )
    case 'checking_review_status':
      return t('sourceControl.actions.checkingReviewStatus', 'Checking review status.')
    case 'review_already_merged':
      return t(
        'sourceControl.actions.reviewAlreadyMerged',
        'Nothing to commit. The review is already merged.'
      )
    case 'publish_branch':
      return t('sourceControl.actions.publishToOrigin', 'Publish this branch to origin.')
    case 'push_linked_review':
      return t(
        'sourceControl.actions.pushLinkedReview',
        'Push updates to the linked review branch.'
      )
    case 'linked_review_target_unavailable':
      return t(
        'sourceControl.actions.linkedReviewUnavailable',
        'The linked review branch is unavailable.'
      )
    case 'force_push_with_lease':
      return t(
        'sourceControl.actions.forcePushWithLease',
        'Force push with lease to update the remote branch.'
      )
    case 'sync_counts':
      return t('sourceControl.actions.syncCounts', 'Pull {{behind}}, push {{ahead}}.', {
        behind: decision.behind ?? 0,
        ahead: decision.ahead ?? 0
      })
    case 'pull_count': {
      const count = decision.count ?? 0
      return count === 1
        ? t('sourceControl.actions.pullCommits_one', 'Pull {{count}} commit.', {
            count
          })
        : t('sourceControl.actions.pullCommits_other', 'Pull {{count}} commits.', {
            count
          })
    }
    case 'push_count': {
      const count = decision.count ?? 0
      return count === 1
        ? t('sourceControl.actions.pushCommits_one', 'Push {{count}} commit.', {
            count
          })
        : t('sourceControl.actions.pushCommits_other', 'Push {{count}} commits.', {
            count
          })
    }
    case 'nothing_to_commit_up_to_date':
      return t('sourceControl.actions.upToDate', 'Nothing to commit. Branch is up to date.')
  }
}
