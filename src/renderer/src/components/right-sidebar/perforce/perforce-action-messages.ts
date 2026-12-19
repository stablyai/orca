import { translate } from '@/i18n/i18n'

/** Confirmations and success toasts of the Source Control panel's Perforce actions. */
export const perforceActionMessages = {
  submittedChange: () => translate('perforce.ui.submittedChange', 'Submitted change'),
  submitDefaultConfirm: () =>
    translate('perforce.ui.submitDefaultChangelistConfirm', 'Submit the default changelist?'),
  revertEntriesConfirm: (paths: readonly string[]) =>
    paths.length === 1
      ? translate(
          'perforce.ui.revertFileConfirm',
          'Revert changes to {{path}}? This cannot be undone.',
          {
            path: paths[0]
          }
        )
      : translate(
          'perforce.ui.revertFilesConfirm',
          'Revert changes to {{total}} files? This cannot be undone.',
          { total: paths.length }
        ),
  createdChangelist: () => translate('perforce.ui.createdChangelist', 'Created changelist'),
  workspaceSynced: () => translate('perforce.ui.workspaceSynced', 'Workspace synced'),
  shelvedChanges: () => translate('perforce.ui.shelvedChanges', 'Shelved changes'),
  descriptionUpdated: () => translate('perforce.ui.descriptionUpdated', 'Description updated'),
  shelved: () => translate('perforce.ui.shelvedToast', 'Shelved'),
  unshelved: () => translate('perforce.ui.unshelvedToast', 'Unshelved'),
  unshelvedFile: () => translate('perforce.ui.unshelvedFile', 'Unshelved file'),
  unshelvedChangelist: (id: number) =>
    translate('perforce.ui.unshelvedChangelist', 'Unshelved changelist {{id}}', { id }),
  deleteWithFilesConfirm: (id: number) =>
    translate(
      'perforce.ui.deleteChangelistWithFilesConfirm',
      'Delete changelist {{id}}? Its shelved and opened files are reverted. This cannot be undone.',
      { id }
    ),
  deletedChangelist: (id: number) =>
    translate('perforce.ui.deletedChangelist', 'Deleted changelist {{id}}', { id }),
  deleteShelfConfirm: (id: number) =>
    translate(
      'perforce.ui.deleteShelfConfirm',
      'Revert the shelved files of changelist {{id}}? The shelf is deleted.',
      { id }
    ),
  shelfDeleted: () => translate('perforce.ui.shelfDeleted', 'Shelf deleted'),
  submitShelvedConfirm: (id: number, keepCopy: boolean) =>
    keepCopy
      ? translate(
          'perforce.ui.submitShelvedKeepCopyConfirm',
          'Submit the shelved files of changelist {{id}}? They are unshelved first and the shelf is copied to a new changelist, then removed.',
          { id }
        )
      : translate(
          'perforce.ui.submitShelvedConfirm',
          'Submit the shelved files of changelist {{id}}? They are unshelved first and the shelf is deleted.',
          { id }
        ),
  submitChangelistConfirm: (id: number) =>
    translate('perforce.ui.submitChangelistConfirm', 'Submit changelist {{id}}?', { id }),
  submittedChangelist: (id: number) =>
    translate('perforce.ui.submittedChangelist', 'Submitted changelist {{id}}', { id })
}
