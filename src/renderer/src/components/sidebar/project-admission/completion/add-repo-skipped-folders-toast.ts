import { toast } from 'sonner'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { translate } from '@/i18n/i18n'

export function showWslFoldersNotAddedToast(count: number): void {
  toast.info(
    translate('sidebar.wslHostOffer.foldersNotAdded', "{{count}} WSL folders weren't added", {
      count,
      defaultValue_one: "{{count}} WSL folder wasn't added"
    }),
    {
      description: translate(
        'sidebar.wslHostOffer.foldersNotAddedWhy',
        'Add them one at a time. Orca then offers the host for each.'
      )
    }
  )
}

export function showSkippedBatchFoldersToast(): void {
  toast.info(
    translate(
      'auto.components.sidebar.useAddRepoLocalFolderFlow.skippedBatchFolders',
      'Some folders were skipped'
    ),
    {
      description: translate(
        'auto.components.sidebar.useAddRepoLocalFolderFlow.skippedBatchFoldersDescription',
        'Add skipped folders individually to review or confirm them.'
      )
    }
  )
}

/** Says how many picked folders were never tried after `failedPath` could not be added. */
export function showBatchStoppedToast(failedPath: string, count: number): void {
  toast.info(
    translate(
      'auto.components.sidebar.useAddRepoLocalFolderFlow.batchStopped',
      '{{count}} more folders weren’t added',
      { count, defaultValue_one: '{{count}} more folder wasn’t added' }
    ),
    {
      description: translate(
        'auto.components.sidebar.useAddRepoLocalFolderFlow.batchStoppedDescription',
        'Orca stopped at “{{folder}}”. Add the rest again.',
        { folder: getRuntimePathBasename(failedPath) || failedPath }
      )
    }
  )
}
