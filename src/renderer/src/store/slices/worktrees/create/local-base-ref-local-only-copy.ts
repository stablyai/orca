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
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncFailed',
    "Couldn't sync {{value0}}",
    {
      value0: branch
    }
  )
}

export function syncUncertainTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncUncertainTitle',
    "Couldn't confirm the {{value0}} sync",
    { value0: branch }
  )
}

export function undoFailedTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoFailed',
    "Couldn't undo the {{value0}} sync",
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

/** "Your 2 commits moved to new branch {{backup}}", with the backup name left to the caller. */
export function movedToBackupFormat(count: number): (slot: string) => string {
  return (slot) =>
    translate(
      'auto.store.slices.worktrees.localBaseRefSyncedMoved',
      'Your {{count}} commits moved to new branch {{value0}}',
      {
        count,
        value0: slot,
        defaultValue_one: 'Your {{count}} commit moved to new branch {{value0}}'
      }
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

export function checkedOutAfterLine(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncedCheckedOutAfter',
    '{{value0}} was checked out as it synced. That checkout’s files were not changed.',
    { value0: branch }
  )
}

export function syncUncertainReason(branch: string, backupBranch: string | undefined): string {
  return backupBranch
    ? translate(
        'auto.store.slices.worktrees.localBaseRefSyncUncertainNamed',
        'If it went through, your commits are on {{value0}}.',
        { value0: backupBranch }
      )
    : translate(
        'auto.store.slices.worktrees.localBaseRefSyncUncertain',
        'If it went through, your commits are on a new branch starting with {{value0}}-backup.',
        { value0: branch }
      )
}

export function undoUncertainReason(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoUncertain',
    'Orca couldn’t confirm whether {{value0}} was restored.',
    { value0: branch }
  )
}

export function stillOnBackupLine(backupBranch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoFailedKept',
    'Your commits are still on {{value0}}.',
    { value0: backupBranch }
  )
}
