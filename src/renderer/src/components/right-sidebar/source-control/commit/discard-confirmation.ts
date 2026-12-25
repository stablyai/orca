import { basename } from '@/lib/path'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiscardAllArea } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type DiscardConfirmationCopy = {
  title: string
  description: string
  confirmLabel: string
  deleteAction: boolean
}

/** Discard deletes untracked and intent-to-add files; staged additions retain their index version. */
export function discardDeletesEntryFile(entry: Pick<GitStatusEntry, 'area' | 'status'>): boolean {
  if (entry.area === 'untracked' || entry.status === 'untracked') {
    return true
  }
  // Worktree-side A and R rows come only from intent-to-add entries, which discard deletes.
  return entry.area === 'unstaged' && (entry.status === 'added' || entry.status === 'renamed')
}

export function getDiscardEntryConfirmationCopy(
  entry: Pick<GitStatusEntry, 'area' | 'path' | 'status'>,
  t: Translate = translate
): DiscardConfirmationCopy {
  const name = basename(entry.path)

  if (discardDeletesEntryFile(entry)) {
    return {
      title: t('common.delete', 'Delete'),
      description: t(
        'auto.components.right.sidebar.source.control.discard.confirmation.d97bf697c9',
        'This will permanently delete this file. This cannot be undone.'
      ),
      deleteAction: true,
      confirmLabel: t('sourceControl.discard.delete', 'Delete')
    }
  }

  if (entry.status === 'deleted') {
    return {
      title: t(
        'auto.components.right.sidebar.source.control.discard.confirmation.5c0bdbc4cb',
        'Restore "{{value0}}"?',
        { value0: name }
      ),
      description: t(
        'sourceControl.discard.restoreStagedVersionDescription',
        'This will restore the last staged version and discard the deletion. This cannot be undone.'
      ),
      deleteAction: false,
      confirmLabel: t('sourceControl.discard.restore', 'Restore')
    }
  }

  return {
    title: t(
      'auto.components.right.sidebar.source.control.discard.confirmation.d4df3a61df',
      'Discard changes to "{{value0}}"?',
      { value0: name }
    ),
    description: t(
      'sourceControl.discard.unstagedChangesDescription',
      'This will revert the unstaged changes to this file. This cannot be undone.'
    ),
    deleteAction: false,
    confirmLabel: t('sourceControl.discard.discard', 'Discard')
  }
}

export function getDiscardAreaConfirmationCopy(
  area: DiscardAllArea,
  count: number,
  t: Translate = translate
): DiscardConfirmationCopy {
  switch (area) {
    case 'untracked':
      return {
        title: t('common.delete', 'Delete'),
        description:
          count === 1
            ? t(
                'sourceControl.discard.deleteUntrackedFileDescription',
                'This will permanently delete this untracked file. This cannot be undone.'
              )
            : t(
                'sourceControl.discard.deleteUntrackedFilesDescription',
                'This will permanently delete these {{count}} untracked files. This cannot be undone.',
                {
                  count,
                  defaultValue_one:
                    'This will permanently delete {{count}} untracked file. This cannot be undone.'
                }
              ),
        deleteAction: true,
        confirmLabel: t('common.delete', 'Delete')
      }
    case 'staged':
      return {
        title: t(
          'auto.components.right.sidebar.source.control.discard.confirmation.5ddd8cac7f',
          'Discard all staged changes?'
        ),
        description: t(
          'sourceControl.discard.stagedDescription',
          'This will revert staged changes and delete staged new files. Files that also have unstaged changes are only unstaged and keep those changes. This cannot be undone.'
        ),
        deleteAction: false,
        confirmLabel: t('sourceControl.discard.discardAll', 'Discard all')
      }
    case 'unstaged':
      return {
        title: t(
          'auto.components.right.sidebar.source.control.discard.confirmation.2ae5a785b3',
          'Discard all unstaged changes?'
        ),
        description:
          count === 1
            ? t(
                'sourceControl.discard.unstagedSelectionIncludingUntrackedDescription',
                'This will revert unstaged changes and permanently delete any untracked files in this selection. This cannot be undone.'
              )
            : t(
                'sourceControl.discard.unstagedFilesIncludingUntrackedDescription',
                'This will revert unstaged changes and permanently delete any untracked files among these {{count}} files. This cannot be undone.',
                {
                  count,
                  defaultValue_one:
                    'This will revert unstaged changes and permanently delete any untracked files among {{count}} file. This cannot be undone.'
                }
              ),
        deleteAction: false,
        confirmLabel: t('sourceControl.discard.discardAll', 'Discard all')
      }
  }
}
