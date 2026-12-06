import { Brain, Loader2, RefreshCw, Settings } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'

export function AiMemoryHostUnavailableState(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <Brain className="size-10 text-muted-foreground/50" />
      <h2 className="text-sm font-medium text-foreground">
        {t('aiMemory.page.hostUnavailableTitle', 'Selected remote server is unavailable')}
      </h2>
      <p className="max-w-md text-xs text-muted-foreground">
        {t(
          'aiMemory.page.hostUnavailableDesc',
          'Choose another host or reconnect this remote Orca server in Settings.'
        )}
      </p>
    </div>
  )
}

export function AiMemoryLoadingState(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      {t('aiMemory.page.loading', 'Loading AI Memory...')}
    </div>
  )
}

export function AiMemoryUnsupportedHostState({
  onRetry
}: {
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <Brain className="size-10 text-muted-foreground/50" />
      <div className="space-y-1">
        <h2 className="text-sm font-medium text-foreground">
          {t('aiMemory.page.unsupportedHostTitle', 'Remote server needs an Orca update')}
        </h2>
        <p className="max-w-md text-xs text-muted-foreground">
          {t(
            'aiMemory.page.unsupportedHostDesc',
            'This remote Orca server does not expose AI Memory RPC methods yet. Update orcad on the remote server and retry.'
          )}
        </p>
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        <RefreshCw className="mr-1.5 size-3.5" />
        {t('common.retry', 'Retry')}
      </Button>
    </div>
  )
}

export function AiMemoryOfflineState({
  error,
  onOpenSettings,
  onRetry
}: {
  error?: string | null
  onOpenSettings: () => void
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <Brain className="size-10 text-muted-foreground/50" />
      <div className="space-y-1">
        <h2 className="text-sm font-medium text-foreground">
          {t('aiMemory.page.offlineTitle', 'AI Memory server is not reachable')}
        </h2>
        <p className="max-w-md text-xs text-muted-foreground">
          {error ??
            t(
              'aiMemory.page.offlineDesc',
              'Configure your server URL and binary path in AI Memory settings, then test the connection.'
            )}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" onClick={onOpenSettings}>
          <Settings className="mr-1.5 size-3.5" />
          {t('aiMemory.page.openSettings', 'Open Settings')}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw className="mr-1.5 size-3.5" />
          {t('common.retry', 'Retry')}
        </Button>
      </div>
    </div>
  )
}
