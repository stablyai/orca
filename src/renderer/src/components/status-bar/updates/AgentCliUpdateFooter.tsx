import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** The status bar popover's batch actions for retrying failed rows and updating startable ones. */
export function AgentCliUpdateFooter({
  updateCount,
  retryCount,
  onUpdateAll,
  onRetryFailed,
  onDismiss
}: {
  updateCount: number
  retryCount: number
  onUpdateAll: () => void
  onRetryFailed: () => void
  onDismiss?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex shrink-0 items-center justify-end gap-2 px-3 pt-1.5 pb-2.5">
      {onDismiss ? (
        <Button type="button" variant="ghost-muted" size="xs" onClick={onDismiss}>
          {t('agentCliUpdate.dismiss', 'Dismiss')}
        </Button>
      ) : null}
      {retryCount > 1 ? (
        <Button
          type="button"
          variant={updateCount > 1 ? 'outline' : 'default'}
          size="xs"
          data-attention-row-action=""
          onClick={() => onRetryFailed()}
        >
          {t('agentCliUpdate.retryFailedCount', 'Retry failed ({{count}})', {
            count: retryCount
          })}
        </Button>
      ) : null}
      {updateCount > 1 ? (
        <Button
          type="button"
          variant="default"
          size="xs"
          data-attention-row-action=""
          onClick={onUpdateAll}
        >
          {t('agentCliUpdate.updateAllCount', 'Update all ({{count}})', {
            count: updateCount
          })}
        </Button>
      ) : null}
    </div>
  )
}
