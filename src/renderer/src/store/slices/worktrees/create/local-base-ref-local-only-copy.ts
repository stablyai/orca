import { translate } from '@/i18n/i18n'
import type { LocalBaseBranchSyncFailure } from '../../../../../../shared/worktree/base-refs/local-base-branch-sync'

export function notUpdatedTitle(branch: string): string {
  return translate('auto.store.slices.worktrees.localBaseRefNotUpdated', '{{value0}} not updated', {
    value0: branch
  })
}

export function syncedTitle(branch: string): string {
  return translate('auto.store.slices.worktrees.localBaseRefSynced', '{{value0}} synced', {
    value0: branch
  })
}

export function restoredTitle(branch: string): string {
  return translate('auto.store.slices.worktrees.localBaseRefRestored', '{{value0}} restored', {
    value0: branch
  })
}

export function syncFailedTitle(branch: string): string {
  return translate('auto.store.slices.worktrees.localBaseRefSyncFailed', '{{value0}} not synced', {
    value0: branch
  })
}

export function syncUncertainTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncUncertainTitle',
    '{{value0}} sync unconfirmed',
    { value0: branch }
  )
}

export function undoFailedTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoFailed',
    '{{value0}} not restored',
    { value0: branch }
  )
}

export function localOnlyReason(count: number, branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefLocalOnlyCommits',
    '{{count}} commits only on local {{value0}}.',
    { count, value0: branch, defaultValue_one: '{{count}} commit only on local {{value0}}.' }
  )
}

export function failureReason(
  failure: LocalBaseBranchSyncFailure,
  branch: string,
  action: 'sync' | 'undo'
): string {
  switch (failure.reason) {
    case 'changed':
      return action === 'undo'
        ? translate(
            'auto.store.slices.worktrees.localBaseRefUndoChanged',
            '{{value0}} moved since the sync.',
            { value0: branch }
          )
        : translate(
            'auto.store.slices.worktrees.localBaseRefSyncChanged',
            'Local {{value0}} changed since this check.',
            { value0: branch }
          )
    case 'checked_out':
      return translate(
        'auto.store.slices.worktrees.localBaseRefSyncCheckedOut',
        '{{value0}} is checked out now.',
        { value0: branch }
      )
    case 'unverifiable':
      return translate(
        'auto.store.slices.worktrees.localBaseRefSyncUnverifiable',
        'Orca couldn’t confirm {{value0}} is free.',
        { value0: branch }
      )
    case 'not_eligible':
      return action === 'undo'
        ? translate(
            'auto.store.slices.worktrees.localBaseRefUndoUnavailable',
            'Undo is no longer available.'
          )
        : translate(
            'auto.store.slices.worktrees.localBaseRefSyncNotEligible',
            'Local {{value0}} no longer qualifies for Sync.',
            { value0: branch }
          )
    case 'busy':
      return translate(
        'auto.store.slices.worktrees.localBaseRefSyncBusy',
        'Orca is still finishing other syncs. Try again.'
      )
    case 'error':
      return translate('auto.store.slices.worktrees.localBaseRefNotUpdatedError', 'Git error.')
  }
}

export function syncActionLabel(pending: boolean): string {
  return pending
    ? translate('auto.store.slices.worktrees.localBaseRefSyncing', 'Syncing…')
    : translate('auto.store.slices.worktrees.localBaseRefSync', 'Sync')
}

export function syncTooltip(count: number, remoteBranch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncTooltip',
    'Move {{count}} commits to a new branch, then match {{value0}}',
    {
      count,
      value0: remoteBranch,
      defaultValue_one: 'Move {{count}} commit to a new branch, then match {{value0}}'
    }
  )
}

export function stopCheckingLabel(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefStopChecking',
    'Stop checking {{value0}}',
    {
      value0: branch
    }
  )
}

export function undoActionLabel(pending: boolean): string {
  return pending
    ? translate('auto.store.slices.worktrees.localBaseRefUndoing', 'Undoing…')
    : translate('auto.store.slices.worktrees.localBaseRefUndo', 'Undo')
}

export function checkAgainLabel(checking: boolean): string {
  return checking
    ? translate('auto.store.slices.worktrees.localBaseRefChecking', 'Checking…')
    : translate('auto.store.slices.worktrees.localBaseRefCheckAgain', 'Check again')
}

/** "New branch {{backup}} has your 2 commits", with the backup name left to the caller. */
export function movedToBackupFormat(count: number): (slot: string) => string {
  return (slot) =>
    translate(
      'auto.store.slices.worktrees.localBaseRefSyncedMoved',
      'New branch {{value0}} has your {{count}} commits',
      {
        count,
        value0: slot,
        defaultValue_one: 'New branch {{value0}} has your {{count}} commit'
      }
    )
}

export function undoUncertainTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoUncertainTitle',
    '{{value0}} restore unconfirmed',
    { value0: branch }
  )
}

/** "{{backup}} may have your commits", with the backup name left to the caller. */
export function mayBeOnBackupFormat(slot: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncUncertainNamed',
    '{{value0}} may have your commits',
    { value0: slot }
  )
}

export function stayOnBackupFormat(slot: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefRestoredKept',
    'Your commits stay on {{value0}}',
    { value0: slot }
  )
}

export function matchesRemoteLine(branch: string, remoteBranch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncedDetail',
    '{{value0}} now matches {{value1}}.',
    { value0: branch, value1: remoteBranch }
  )
}

/** "Check git status on {{branch}} before committing.", with the branch name left to the caller. */
export function checkedOutAfterFormat(slot: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncedCheckedOutAfter',
    'Check git status on {{value0}} before committing.',
    { value0: slot }
  )
}

export function syncUncertainReason(branch: string, backupBranch: string | undefined): string {
  return backupBranch
    ? mayBeOnBackupFormat(backupBranch)
    : translate(
        'auto.store.slices.worktrees.localBaseRefSyncUncertain',
        'Your commits may be on a new branch starting with {{value0}}-backup',
        { value0: branch }
      )
}

/** "{{backup}} still has your commits", with the backup name left to the caller. */
export function stillHasCommitsFormat(slot: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoUncertain',
    '{{value0}} still has your commits',
    { value0: slot }
  )
}

export function stillOnBackupLine(backupBranch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoFailedKept',
    'Your commits are still on {{value0}}.',
    { value0: backupBranch }
  )
}
