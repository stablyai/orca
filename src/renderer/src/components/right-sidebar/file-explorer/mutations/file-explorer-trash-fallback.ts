import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { isTrashDeleteFailure } from '../../../../../../shared/file-access/trash-delete-failure'

type DeleteWithPermanentFallbackParams = {
  name: string
  isRemote: boolean
  isWindows: boolean
  /** The user already agreed to a delete that has no Trash. */
  confirmedPermanent: boolean
  confirm: ConfirmationDialogContextValue
  deletePath: (options?: { permanent?: boolean }) => Promise<void>
  beforePermanentDelete: () => void
}

// Null means cancellation; only a failed local Trash operation permits the permanent retry.
export async function deleteWithPermanentFallback({
  name,
  isRemote,
  isWindows,
  confirmedPermanent,
  confirm,
  deletePath,
  beforePermanentDelete
}: DeleteWithPermanentFallbackParams): Promise<{ permanent: boolean } | null> {
  try {
    await deletePath({ permanent: confirmedPermanent })
    return { permanent: confirmedPermanent }
  } catch (error) {
    if (isRemote || !isTrashDeleteFailure(error)) {
      throw error
    }
  }
  const confirmed = await confirm({
    title: translate('common.delete', 'Delete'),
    description: [
      isWindows
        ? translate(
            'fileExplorer.trashFailed.titleRecycleBin',
            "Couldn't move '{{name}}' to the Recycle Bin. Delete it permanently?",
            { name }
          )
        : translate(
            'fileExplorer.trashFailed.titleTrash',
            "Couldn't move '{{name}}' to the Trash. Delete it permanently?",
            { name }
          ),
      translate('fileExplorer.trashFailed.description', 'This cannot be undone.')
    ].join('\n'),
    confirmLabel: translate('common.delete', 'Delete'),
    confirmVariant: 'destructive',
    surface: 'security'
  })
  if (!confirmed) {
    return null
  }
  beforePermanentDelete()
  await deletePath({ permanent: true })
  return { permanent: true }
}
