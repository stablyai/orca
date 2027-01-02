import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** Stands where a Gitea list would be when its read failed, so it never reads as empty. */
export function GiteaReadFailed({
  message,
  onRetry
}: {
  message: string
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="alert" className="flex items-center gap-2 px-1 py-3 text-sm text-muted-foreground">
      <span className="min-w-0 flex-1">{message}</span>
      <Button variant="outline" size="xs" onClick={onRetry}>
        {t('gitea.readFailed.retry', 'Retry')}
      </Button>
    </div>
  )
}
