import { translate } from '@/i18n/i18n'
import type { StackCommitEditState } from './use-stack-commit-editability'

/** Replaces Monaco's bare "Cannot edit in read-only editor" with why this commit diff is read-only. */
export function stackCommitReadOnlyMessage(state: StackCommitEditState): string | undefined {
  if (state.editable) {
    return undefined
  }
  switch (state.reason) {
    case 'pending':
      return translate(
        'editor.stackCommitEdit.readOnly.pending',
        'Checking whether this commit can be edited…'
      )
    case 'not-in-stack':
      return translate(
        'editor.stackCommitEdit.readOnly.notInStack',
        "This commit can't be edited: it isn't in the current branch's stack (it's already in the base branch, or HEAD doesn't contain it)."
      )
    case 'merge-in-range':
      return translate(
        'editor.stackCommitEdit.readOnly.mergeInRange',
        "This commit can't be edited: a merge commit comes after it on this branch."
      )
    case 'operation-in-progress':
      return translate(
        'editor.stackCommitEdit.readOnly.operationInProgress',
        "This commit can't be edited while a merge, rebase, cherry-pick or revert is in progress."
      )
    case 'unsupported-file':
      return translate(
        'editor.stackCommitEdit.readOnly.unsupportedFile',
        "This file can't be edited in a commit (it's binary, a symlink, a submodule, deleted, or shown through a diff text converter)."
      )
    case 'check-failed':
      return translate(
        'editor.stackCommitEdit.readOnly.checkFailed',
        "Couldn't check whether this commit can be edited: {{error}}",
        { error: state.detail }
      )
  }
}
