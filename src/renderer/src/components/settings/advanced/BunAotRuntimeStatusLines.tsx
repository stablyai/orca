import { RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** Why the runtime is held back, or that it is running now. */
export function BunAotRuntimeStatusLine({
  killSwitched,
  disabledAfterFailure,
  activeInSession,
  failure
}: {
  killSwitched: boolean
  disabledAfterFailure: boolean
  activeInSession: boolean
  failure: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  return killSwitched ? (
    <p className="text-xs text-status-warning-text">
      {t(
        'settings.experimental.bunAotRuntime.killSwitched',
        'Temporarily paused by a remote safety policy. Orca will use the standard Electron runtime.'
      )}
    </p>
  ) : disabledAfterFailure ? (
    <p className="text-xs text-status-warning-text">
      {failure ||
        t(
          'settings.experimental.bunAotRuntime.disabledAfterFailure',
          'Automatically paused for this version after a helper startup failure. Toggle on to retry.'
        )}
    </p>
  ) : activeInSession ? (
    <p className="text-xs text-status-success">
      {t('settings.experimental.bunAotRuntime.active', 'Active in this session.')}
    </p>
  ) : null
}

export function BunAotRuntimeDownloadError({
  error,
  onRetry
}: {
  error: string
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2">
      <p className="text-xs text-destructive">{error}</p>
      <Button size="sm" variant="outline" className="shrink-0" onClick={onRetry}>
        {t('settings.experimental.bunAotRuntime.retry', 'Retry download')}
      </Button>
    </div>
  )
}

export function BunAotRuntimeRestartBanner({
  relaunching,
  onRelaunch
}: {
  relaunching: boolean
  onRelaunch: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2">
      <p className="text-xs text-status-warning-text">
        {t(
          'settings.experimental.bunAotRuntime.restartBanner',
          'Restart Orca to apply the runtime change.'
        )}
      </p>
      <Button
        size="sm"
        variant="default"
        className="shrink-0"
        disabled={relaunching}
        onClick={onRelaunch}
      >
        <RotateCw className={`size-3 ${relaunching ? 'animate-spin' : ''}`} />
        {relaunching
          ? t('settings.experimental.bunAotRuntime.restarting', 'Restarting…')
          : t('settings.experimental.bunAotRuntime.restartNow', 'Restart now')}
      </Button>
    </div>
  )
}
