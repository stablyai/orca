// @protected-copy
import type { Translate } from '@/i18n/use-translate'
import { deleteWorktreeUnsavedLossText } from './DeleteWorktreeChangesFileList'
import type { DeleteWorktreeChangeCheckState } from './delete-worktree-dirty-change-counts'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'

type DeleteWorktreeLossFacts = {
  /** Undefined while no uncommitted change is known; 0 when there are some but uncounted. */
  changeCount: number | undefined
  checkState: DeleteWorktreeChangeCheckState | undefined
  unsavedCount: number
  localFilesState: DeleteWorktreeLocalFilesState | undefined
  /** The line must not vanish under the user, even with nothing left to lose. */
  staysOpen: boolean
}

type MainLine = { tone: 'checking' | 'clean' | 'muted' | 'warning' | 'danger'; text: string }

/** What deleting a workspace loses, in words; null when there is nothing to say. */
export function describeDeleteWorktreeLoss(facts: DeleteWorktreeLossFacts, t: Translate) {
  const { changeCount, checkState, localFilesState } = facts
  const unsavedText = deleteWorktreeUnsavedLossText(facts.unsavedCount, t)
  const uncommittedText = uncommittedLossText(changeCount, t)
  const realLossText = [uncommittedText, unsavedText].filter(Boolean).join(' · ')
  const localOnlyText = localOnlyLossText(localFilesState, t)
  const localOnlyFailure = localOnlyFailureText(localFilesState, t)
  // A refused delete's fallback count is not a finished check, so follow the Git check itself.
  const changesChecking = checkState === 'checking'
  const changesFailed = checkState === 'unavailable'
  const localOnlyChecking = localFilesState?.status === 'checking'
  const checkingLabel = t('components.workspace.delete.changes.checking', 'Checking for changes…')
  const failedLabel = t(
    'components.workspace.delete.changes.unavailable',
    'Changes could not be checked'
  )

  const mainLine = (): MainLine | null => {
    if (realLossText) {
      return { tone: uncommittedText ? 'danger' : 'warning', text: realLossText }
    }
    if (changesFailed) {
      return { tone: 'warning', text: failedLabel }
    }
    if (localOnlyText) {
      return { tone: 'muted', text: localOnlyText }
    }
    if (changesChecking || (localOnlyChecking && checkState !== 'complete')) {
      return { tone: 'checking', text: checkingLabel }
    }
    if (checkState === 'complete') {
      return {
        tone: localOnlyFailure ? 'muted' : 'clean',
        text: t('components.workspace.delete.changes.none', 'No uncommitted changes')
      }
    }
    if (localOnlyFailure) {
      return { tone: 'muted', text: localOnlyFailure }
    }
    return facts.staysOpen
      ? {
          tone: 'clean',
          text: t('components.workspace.delete.changes.noUnsaved', 'No unsaved files')
        }
      : null
  }
  const line = mainLine()
  if (!line) {
    return null
  }

  // Secondary facts stay on the collapsed line so a failed check never hides a known loss.
  const note = [
    realLossText || changesFailed ? localOnlyText : null,
    realLossText && changesFailed ? failedLabel : null,
    line.text === localOnlyFailure ? null : localOnlyFailure
  ]
    .filter(Boolean)
    .join(' · ')
  const stillCheckingLabel =
    line.tone === 'checking'
      ? null
      : changesChecking
        ? checkingLabel
        : localOnlyChecking
          ? t('components.workspace.delete.localOnlyFiles.checking', 'Checking local-only files…')
          : null
  return { ...line, note, uncommittedText, unsavedText, stillCheckingLabel }
}

function uncommittedLossText(changeCount: number | undefined, t: Translate): string | null {
  if (changeCount === undefined) {
    return null
  }
  return changeCount > 0
    ? t('worktree.delete.loss.uncommittedShort', '{{count}} uncommitted', { count: changeCount })
    : t('worktree.delete.loss.uncountedShort', 'Uncommitted')
}

function localOnlyLossText(
  state: DeleteWorktreeLocalFilesState | undefined,
  t: Translate
): string | null {
  const files = state?.status === 'complete' ? state.files : undefined
  if (!files || files.count <= 0) {
    return null
  }
  return files.complete === false
    ? t('components.workspace.delete.localOnlyFiles.countPlus', '{{count}}+ local-only files', {
        count: files.count
      })
    : t('components.workspace.delete.localOnlyFiles.count', '{{count}} local-only files', {
        count: files.count,
        defaultValue_one: '{{count}} local-only file'
      })
}

function localOnlyFailureText(
  state: DeleteWorktreeLocalFilesState | undefined,
  t: Translate
): string | null {
  if (state?.status === 'unsupported') {
    return t(
      'components.workspace.delete.localOnlyFiles.unavailable',
      'Local-only files not checked'
    )
  }
  return state?.status === 'complete' && state.files.count === 0 && !state.files.complete
    ? t(
        'components.workspace.delete.localOnlyFiles.unchecked',
        'Local-only files could not be fully checked'
      )
    : null
}
