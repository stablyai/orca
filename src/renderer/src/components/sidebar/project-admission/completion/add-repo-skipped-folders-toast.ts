import { toast } from 'sonner'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { middleEllipsis } from '#shared/text/middle-ellipsis'
import { getIntlLocale, translate } from '@/i18n/i18n'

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

export function showSkippedBatchFoldersToast({
  paths,
  firstUntried,
  pickedPaths
}: {
  paths: readonly string[]
  firstUntried: number
  pickedPaths: readonly string[]
}): void {
  const title = translate(
    'auto.components.sidebar.useAddRepoLocalFolderFlow.skippedBatchFolders',
    'Some folders were skipped'
  )
  const locale = getIntlLocale()
  // The picker's order distinguishes equal names without showing their parent directories.
  let position = firstUntried
  const labels = paths.slice(firstUntried, firstUntried + 3).map((path) => {
    position = pickedPaths.indexOf(path, position) + 1
    const name = getRuntimePathBasename(path)
    const short = middleEllipsis(name, (part) => part.length <= 20, locale)
    return `#${position.toLocaleString(locale)} ${short}`.trimEnd()
  })
  // Folders skipped earlier for individual review were already attempted.
  const remaining = paths.length - firstUntried - labels.length
  if (remaining > 0) {
    labels.push(`+${remaining.toLocaleString(locale)}`)
  }
  toast.info([title, ...labels].join(' · '), {
    description: translate(
      'auto.components.sidebar.useAddRepoLocalFolderFlow.skippedBatchFoldersDescription',
      'Add skipped folders individually to review or confirm them.'
    )
  })
}
