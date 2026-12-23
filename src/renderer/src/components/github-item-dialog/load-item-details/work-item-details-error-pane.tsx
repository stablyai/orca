import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { wslNotRunningRefusalDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

/** The details load error; a stopped-WSL refusal offers Retry, the user act that may start it. */
export function WorkItemDetailsErrorPane({
  error,
  onRetryStartingWsl
}: {
  error: string
  onRetryStartingWsl: () => void
}) {
  const t = useTranslate()
  if (wslNotRunningRefusalDistro(error) === null) {
    return <div className="px-4 py-6 text-[12px] text-destructive wrap-anywhere">{error}</div>
  }
  return (
    <div className="flex items-center gap-2 px-4 py-6 text-[12px] text-muted-foreground">
      <span className="min-w-0 flex-1 wrap-anywhere">{error}</span>
      <Button variant="ghost" size="xs" onClick={onRetryStartingWsl}>
        {t('common.retry', 'Retry')}
      </Button>
    </div>
  )
}

/** Stands in for a description that could not be read; it must not look empty or be editable. */
export function WorkItemDescriptionUnavailable({ onRetry }: { onRetry: () => void }) {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
      <span className="min-w-0 flex-1 wrap-anywhere">
        {t(
          'auto.components.GitHubItemDialog.unableToLoadDetails',
          'Unable to load details for this GitHub item.'
        )}
      </span>
      <Button variant="ghost" size="xs" onClick={onRetry}>
        {t('common.retry', 'Retry')}
      </Button>
    </div>
  )
}
