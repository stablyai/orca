import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'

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
  return (
    <div className="mx-3 my-2 flex items-center gap-2 text-xs text-muted-foreground" role="status">
      {loading ? (
        <>
          <LoadingSpinner className="size-3.5" />
          <span>{t('worktreeJumpPalette.taskSearchLoading', 'Searching tasks…')}</span>
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">
            {t('worktreeJumpPalette.taskSearchFailed', 'Some task sources could not be searched')}:{' '}
            {failures.join(', ')}
          </span>
          <Button variant="ghost" size="sm" onClick={onRetry}>
            {t('worktreeJumpPalette.taskSearchRetry', 'Retry')}
          </Button>
        </>
      )}
    </div>
  )
}
