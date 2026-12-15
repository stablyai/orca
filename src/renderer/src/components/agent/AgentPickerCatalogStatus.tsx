import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { retryAgentPickerCatalog } from './agent-launch-picker-acquisition'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** Why the agent's model list is short or missing, with Retry when another read can help. */
export function AgentPickerCatalogStatus({
  entry,
  message,
  retryable
}: {
  entry: AgentPickerEntry
  message: string
  retryable: boolean
}) {
  const t = useTranslate()
  const { ownerKey } = entry
  return (
    <div
      className="flex min-h-9 items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground"
      role="status"
    >
      <span className="min-w-0 flex-1">{message}</span>
      {retryable && ownerKey ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => retryAgentPickerCatalog(ownerKey, entry.agent, true)}
        >
          {t('agentPicker.retryModels', 'Retry')}
        </Button>
      ) : null}
    </div>
  )
}
