import { Button } from '../../../ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function AgentLaunchSettingsUnread({
  kind,
  onRetry
}: {
  kind: 'unsupported' | 'failed'
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-agent-settings-state={kind} className="space-y-2 text-sm text-muted-foreground">
      <p>
        {kind === 'unsupported'
          ? t('settings.agents.updateHost', 'Update this server to edit its agent launch settings.')
          : t(
              'settings.agents.readFailed',
              'Couldn’t read agent settings. Check the host connection and try again.'
            )}
      </p>
      {kind === 'failed' ? (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
          {t('auto.components.settings.AgentsPane.retryDetection', 'Retry')}
        </Button>
      ) : null}
    </div>
  )
}
