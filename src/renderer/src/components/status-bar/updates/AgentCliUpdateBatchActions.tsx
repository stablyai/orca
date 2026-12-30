import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  agentCliUpdateStartable,
  type AgentCliUpdateHostRow
} from '#shared/agent-launch/installation/agent-cli-update-runs'

/** Update all and Retry failed, each once it would start more than one CLI. */
export function AgentCliUpdateBatchActions({
  rows,
  onUpdateAll,
  onRetryFailed
}: {
  rows: readonly AgentCliUpdateHostRow[]
  onUpdateAll: () => void
  onRetryFailed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const retryCount = rows.filter(
    (row) => row.run?.phase === 'failed' && !row.update?.message
  ).length
  const updateCount = rows.filter(
    (row) => agentCliUpdateStartable(row) && row.run?.phase !== 'failed'
  ).length
  return (
    <>
      {retryCount > 1 ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-attention-row-action=""
          onClick={onRetryFailed}
        >
          {t('agentCliUpdate.retryFailedCount', 'Retry failed ({{count}})', {
            count: retryCount
          })}
        </Button>
      ) : null}
      {updateCount > 1 ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-attention-row-action=""
          onClick={onUpdateAll}
        >
          {t('agentCliUpdate.updateAllCount', 'Update all ({{count}})', {
            count: updateCount
          })}
        </Button>
      ) : null}
    </>
  )
}
