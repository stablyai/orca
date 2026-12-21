import { AlertTriangle, CheckCircle2, Download, RotateCw } from 'lucide-react'
import type { BunAotRuntimeStatus } from '../../../../../shared/runtime/bun-aot-runtime-contract'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type Props = {
  open: boolean
  mode: 'enable' | 'disable'
  status: BunAotRuntimeStatus | null
  killSwitched: boolean
  isBusy: boolean
  relaunching: boolean
  onOpenChange: (open: boolean) => void
  onCancelDownload: () => void
  onRetryDownload: () => void
  onRelaunch: () => void
}

export function BunAotRuntimeDownloadDialog({
  open,
  mode,
  status,
  killSwitched,
  isBusy,
  relaunching,
  onOpenChange,
  onCancelDownload,
  onRetryDownload,
  onRelaunch
}: Props): React.JSX.Element {
  const t = useTranslate()
  const progressPercent =
    status?.totalBytes && status.totalBytes > 0
      ? Math.min(100, Math.round((status.downloadedBytes / status.totalBytes) * 100))
      : null

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && isBusy && !killSwitched) {
          onCancelDownload()
          return
        }
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              {killSwitched && mode === 'enable' ? (
                <AlertTriangle className="size-4 text-status-warning" />
              ) : status?.state === 'ready' || mode === 'disable' ? (
                <CheckCircle2 className="size-4 text-status-success" />
              ) : status?.state === 'stalled' || status?.state === 'error' ? (
                <AlertTriangle className="size-4 text-status-warning" />
              ) : (
                <Download className="size-4 text-primary" />
              )}
              {mode === 'disable'
                ? t(
                    'settings.experimental.bunAotRuntime.dialog.disableTitle',
                    'Restart to restore standard runtime'
                  )
                : killSwitched
                  ? t(
                      'settings.experimental.bunAotRuntime.dialog.pausedTitle',
                      'Bun AOT runtime paused'
                    )
                  : status?.state === 'ready'
                    ? t(
                        'settings.experimental.bunAotRuntime.dialog.readyTitle',
                        'Bun AOT runtime ready'
                      )
                    : t(
                        'settings.experimental.bunAotRuntime.dialog.downloadTitle',
                        'Downloading Bun AOT runtime'
                      )}
            </span>
          </DialogTitle>
          <DialogDescription>
            {mode === 'disable'
              ? t(
                  'settings.experimental.bunAotRuntime.dialog.disableDesc',
                  'Quibo will switch back to the standard Electron helper runtime on restart.'
                )
              : killSwitched
                ? t(
                    'settings.experimental.bunAotRuntime.killSwitched',
                    'Temporarily paused by a remote safety policy. Quibo will use the standard Electron runtime.'
                  )
                : status?.state === 'ready'
                  ? t(
                      'settings.experimental.bunAotRuntime.dialog.readyDesc',
                      'Restart Quibo to launch background helpers with the compiled Bun AOT runtime.'
                    )
                  : t(
                      'settings.experimental.bunAotRuntime.dialog.downloadDesc',
                      'Fetching the native Bun AOT helper binary for your machine. You can cancel anytime to stay on the standard runtime.'
                    )}
          </DialogDescription>
        </DialogHeader>

        {mode === 'enable' && !killSwitched && status && status.state !== 'ready' ? (
          <div className="space-y-3 py-1">
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-all duration-200"
                style={{ width: `${progressPercent ?? (isBusy ? 15 : 0)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {status.state === 'verifying'
                  ? t('settings.experimental.bunAotRuntime.verifying', 'Verifying checksum…')
                  : status.state === 'stalled'
                    ? t(
                        'settings.experimental.bunAotRuntime.stalled',
                        'Download stalled — no data received for {{seconds}}s.',
                        { seconds: String(status.stalledSeconds) }
                      )
                    : status.state === 'error'
                      ? t('settings.experimental.bunAotRuntime.failed', 'Download failed.')
                      : t('settings.experimental.bunAotRuntime.downloading', 'Downloading…')}
              </span>
              <span>
                {formatMegabytes(status.downloadedBytes)}
                {status.totalBytes ? ` / ${formatMegabytes(status.totalBytes)}` : ''}
              </span>
            </div>

            {status.state === 'stalled' ? (
              <div className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-text">
                {t(
                  'settings.experimental.bunAotRuntime.stalledHint',
                  'The download has stopped making progress. You can retry or cancel now and keep using the standard runtime.'
                )}
              </div>
            ) : null}

            {status.state === 'error' && status.error ? (
              <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {status.error}
              </div>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="sm:justify-end">
          {mode === 'enable' && killSwitched ? (
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.close', 'Close')}
            </Button>
          ) : mode === 'disable' || status?.state === 'ready' ? (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                {t('settings.experimental.bunAotRuntime.later', 'Restart later')}
              </Button>
              <Button disabled={relaunching} onClick={onRelaunch}>
                <RotateCw className={`mr-1.5 size-3.5 ${relaunching ? 'animate-spin' : ''}`} />
                {relaunching
                  ? t('settings.experimental.bunAotRuntime.restarting', 'Restarting…')
                  : t('settings.experimental.bunAotRuntime.restartNow', 'Restart now')}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onCancelDownload}>
                {t(
                  'settings.experimental.bunAotRuntime.escapeHatch',
                  'Cancel & use standard runtime'
                )}
              </Button>
              {!killSwitched && (status?.state === 'stalled' || status?.state === 'error') ? (
                <Button onClick={onRetryDownload}>
                  {t('settings.experimental.bunAotRuntime.retry', 'Retry download')}
                </Button>
              ) : null}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
