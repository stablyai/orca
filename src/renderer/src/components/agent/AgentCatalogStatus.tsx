import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function AgentCatalogStatus({
  message,
  onRetry
}: {
  message: string
  onRetry?: () => void
}) {
  const t = useTranslate()
  return (
    <div
      className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted-foreground"
      role="status"
    >
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
          {t('agentPicker.retryModels', 'Retry')}
        </Button>
      )}
    </div>
  )
}
