import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { PaletteRetryButton } from '../rows/worktree-jump-palette-row-content'

export function WorktreeJumpPaletteTaskSearchStatus({
  loading,
  failures,
  onRetry
}: {
  loading: boolean
  failures: readonly string[]
  onRetry: () => void
}) {
  const t = useTranslate()
  if (!loading && !failures.length) {
    return null
  }
  // A failed host shows with Retry as soon as it fails, while other sources keep searching.
  return (
    <>
      {failures.length ? (
        <div
          className="mx-3 my-2 flex items-center gap-2 text-xs text-muted-foreground"
          role="status"
        >
          <span className="min-w-0 flex-1 truncate">
            {t('worktreeJumpPalette.taskSearchFailed', 'Some task sources could not be searched')}:{' '}
            {failures.join(', ')}
          </span>
          <PaletteRetryButton source="tasks" onRetry={onRetry} />
        </div>
      ) : null}
      {loading ? (
        <div
          className="mx-3 my-2 flex items-center gap-2 text-xs text-muted-foreground"
          role="status"
        >
          <LoadingSpinner className="size-3.5" />
          <span>{t('worktreeJumpPalette.taskSearchLoading', 'Searching tasks…')}</span>
        </div>
      ) : null}
    </>
  )
}
