import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../section-layout/SettingsGroup'

/** The group while its details load, or why they couldn't be read. */
export function McpServerLaunchPlaceholder({
  title,
  loading,
  loadError,
  onRetry
}: {
  title: string
  loading: boolean
  loadError: string | null
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup title={title}>
      {loadError ? (
        <div
          data-settings-row=""
          className="flex flex-wrap items-center justify-between gap-3 py-3"
        >
          <p className="min-w-0 flex-1 text-sm text-destructive" role="alert">
            {loadError}
          </p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw />
            {t('settings.mcpServers.retry', 'Retry')}
          </Button>
        </div>
      ) : loading ? (
        <div
          data-settings-row=""
          className="flex items-center gap-2 py-3 text-sm text-muted-foreground"
          role="status"
        >
          <Loader2 className="size-4 animate-spin" />
          <span>{t('settings.mcpServers.launch.loading', 'Reading server details…')}</span>
        </div>
      ) : null}
    </SettingsGroup>
  )
}
