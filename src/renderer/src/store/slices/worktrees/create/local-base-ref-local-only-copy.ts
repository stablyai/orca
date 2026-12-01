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
    case 'error':
      return translate('auto.store.slices.worktrees.localBaseRefNotUpdatedError', 'Git error.')
  }
}
