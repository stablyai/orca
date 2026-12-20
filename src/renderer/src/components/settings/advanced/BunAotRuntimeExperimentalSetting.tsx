import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, RotateCw } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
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
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function BunAotRuntimeExperimentalSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const runtimeApi = window.api?.app?.bunAotRuntime

  const [status, setStatus] = useState<BunAotRuntimeStatus | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<'enable' | 'disable'>('enable')
  const [relaunching, setRelaunching] = useState(false)

  useEffect(() => {
    if (!runtimeApi) {
      return
    }
    let active = true
    void runtimeApi
      .getStatus()
      .then((next) => {
        if (active) {
          setStatus(next)
        }
      })
      .catch(() => {})
    const unsubscribe = runtimeApi.onProgress((next) => {
      if (active) {
        setStatus(next)
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [runtimeApi])

  if (!runtimeApi || status?.supported === false) {
    return null
  }

  const searchEntry = getExperimentalSearchEntry().bunAotRuntime
  if (!matchesSettingsSearch(searchQuery, [searchEntry])) {
    return null
  }

  const killSwitched = status?.killSwitched === true
  const disabledAfterFailure = status?.disabledAfterFailure === true
  const bundled = status?.bundled === true
  const effectiveEnabled =
    !killSwitched &&
    !disabledAfterFailure &&
    settings.experimentalBunAotRuntimeOptOut !== true &&
    (settings.experimentalBunAotRuntime === true || status?.enrolledByRollout === true)
  const activeInSession = status?.activeInSession ?? runtimeApi.activeInSession === true
  const isBusy =
    status?.state === 'downloading' || status?.state === 'stalled' || status?.state === 'verifying'
  const progressPercent =
    status?.totalBytes && status.totalBytes > 0
      ? Math.min(100, Math.round((status.downloadedBytes / status.totalBytes) * 100))
      : null

  const startDownloadAndEnable = async (): Promise<void> => {
    setDialogMode('enable')
    setDialogOpen(true)
    const next = await runtimeApi.install()
    setStatus(next)
    if (next.state === 'ready' && !next.killSwitched) {
      await updateSettings({
        experimentalBunAotRuntime: true,
        experimentalBunAotRuntimeOptOut: false
      })
    }
  }

  const handleToggle = async (checked: boolean): Promise<void> => {
    if (checked) {
      const current = await runtimeApi.getStatus()
      setStatus(current)
      if (current.killSwitched) {
        return
      }
      if (current.state === 'ready' || current.bundled) {
        const next = current.disabledAfterFailure ? await runtimeApi.install() : current
        setStatus(next)
        if (next.state !== 'ready' || next.killSwitched) {
          return
        }
        await updateSettings({
          experimentalBunAotRuntime: true,
          experimentalBunAotRuntimeOptOut: false
        })
        if (!activeInSession) {
          setDialogMode('enable')
          setDialogOpen(true)
        }
      } else {
        void startDownloadAndEnable()
      }
      return
    }
    if (isBusy) {
      const cancelled = await runtimeApi.cancel()
      setStatus(cancelled)
    }
    await updateSettings({
      experimentalBunAotRuntime: false,
      experimentalBunAotRuntimeOptOut: true
    })
    if (activeInSession) {
      setDialogMode('disable')
      setDialogOpen(true)
    }
  }

  const handleEscapeHatchCancel = async (): Promise<void> => {
    const next = await runtimeApi.cancel()
    setStatus(next)
    await updateSettings({
      experimentalBunAotRuntime: false,
      experimentalBunAotRuntimeOptOut: true
    })
    setDialogOpen(false)
  }

  const handleRelaunch = async (): Promise<void> => {
    if (relaunching) {
      return
    }
    setRelaunching(true)
    try {
      await window.api.app.relaunch()
    } catch {
      setRelaunching(false)
    }
  }

  const restartPending =
    (effectiveEnabled && !activeInSession && status?.state === 'ready') ||
    (!effectiveEnabled && activeInSession)

  return (
    <>
      <SearchableSetting
        title={t('settings.experimental.bunAotRuntime.title', 'Bun AOT runtime')}
        description={t(
          'settings.experimental.bunAotRuntime.description',
          'Download a native runtime for faster startup and lower memory use.'
        )}
        keywords={searchEntry.keywords}
        className="space-y-3 py-3"
        id="experimental-bun-aot-runtime"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 shrink space-y-1">
            <Label>{t('settings.experimental.bunAotRuntime.title', 'Bun AOT runtime')}</Label>
            <p className="text-xs text-muted-foreground">
              {bundled
                ? t(
                    'settings.experimental.bunAotRuntime.bundledCopy',
                    'Run background helpers on the bundled native Bun AOT runtime for faster startup and lower memory use. Restart to apply. Turn off to switch back to Electron.'
                  )
                : t(
                    'settings.experimental.bunAotRuntime.copy',
                    'Download Bun AOT (~88 MB) to start background helpers faster and use less memory. Restart to apply. Turn off to switch back to Electron.'
                  )}
            </p>
            {killSwitched ? (
              <p className="text-xs text-status-warning-text">
                {t(
                  'settings.experimental.bunAotRuntime.killSwitched',
                  'Temporarily paused by a remote safety policy. Orca will use the standard Electron runtime.'
                )}
              </p>
            ) : disabledAfterFailure ? (
              <p className="text-xs text-status-warning-text">
                {t(
                  'settings.experimental.bunAotRuntime.disabledAfterFailure',
                  'Automatically paused for this version after a helper startup failure. Toggle on to retry.'
                )}
              </p>
            ) : activeInSession ? (
              <p className="text-xs text-status-success">
                {t('settings.experimental.bunAotRuntime.active', 'Active in this session.')}
              </p>
            ) : null}
          </div>
          <Switch
            aria-label={t(
              'settings.experimental.bunAotRuntime.toggleLabel',
              'Toggle Bun AOT runtime'
            )}
            checked={effectiveEnabled || isBusy}
            disabled={relaunching || killSwitched}
            onCheckedChange={(checked) => void handleToggle(checked)}
          />
        </div>

        {!dialogOpen &&
        !killSwitched &&
        effectiveEnabled &&
        !activeInSession &&
        status?.state === 'error' &&
        status.error ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2">
            <p className="text-xs text-destructive">{status.error}</p>
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              onClick={() => void startDownloadAndEnable()}
            >
              {t('settings.experimental.bunAotRuntime.retry', 'Retry download')}
            </Button>
          </div>
        ) : null}

        {restartPending && !dialogOpen ? (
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
              onClick={() => void handleRelaunch()}
            >
              <RotateCw className={`size-3 ${relaunching ? 'animate-spin' : ''}`} />
              {relaunching
                ? t('settings.experimental.bunAotRuntime.restarting', 'Restarting…')
                : t('settings.experimental.bunAotRuntime.restartNow', 'Restart now')}
            </Button>
          </div>
        ) : null}
      </SearchableSetting>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open && isBusy && !killSwitched) {
            void handleEscapeHatchCancel()
            return
          }
          setDialogOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <span className="inline-flex items-center gap-2">
                {killSwitched && dialogMode === 'enable' ? (
                  <AlertTriangle className="size-4 text-status-warning" />
                ) : status?.state === 'ready' || dialogMode === 'disable' ? (
                  <CheckCircle2 className="size-4 text-status-success" />
                ) : status?.state === 'stalled' || status?.state === 'error' ? (
                  <AlertTriangle className="size-4 text-status-warning" />
                ) : (
                  <Download className="size-4 text-primary" />
                )}
                {dialogMode === 'disable'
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
              {dialogMode === 'disable'
                ? t(
                    'settings.experimental.bunAotRuntime.dialog.disableDesc',
                    'Orca will switch back to the standard Electron helper runtime on restart.'
                  )
                : killSwitched
                  ? t(
                      'settings.experimental.bunAotRuntime.killSwitched',
                      'Temporarily paused by a remote safety policy. Orca will use the standard Electron runtime.'
                    )
                  : status?.state === 'ready'
                    ? t(
                        'settings.experimental.bunAotRuntime.dialog.readyDesc',
                        'Restart Orca to launch background helpers with the compiled Bun AOT runtime.'
                      )
                    : t(
                        'settings.experimental.bunAotRuntime.dialog.downloadDesc',
                        'Fetching the native Bun AOT helper binary for your machine. You can cancel anytime to stay on the standard runtime.'
                      )}
            </DialogDescription>
          </DialogHeader>

          {dialogMode === 'enable' && !killSwitched && status && status.state !== 'ready' ? (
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
            {dialogMode === 'enable' && killSwitched ? (
              <Button variant="outline" onClick={() => setDialogOpen(false)}>
                {t('common.close', 'Close')}
              </Button>
            ) : dialogMode === 'disable' || status?.state === 'ready' ? (
              <>
                <Button variant="outline" onClick={() => setDialogOpen(false)}>
                  {t('settings.experimental.bunAotRuntime.later', 'Restart later')}
                </Button>
                <Button disabled={relaunching} onClick={() => void handleRelaunch()}>
                  <RotateCw className={`mr-1.5 size-3.5 ${relaunching ? 'animate-spin' : ''}`} />
                  {relaunching
                    ? t('settings.experimental.bunAotRuntime.restarting', 'Restarting…')
                    : t('settings.experimental.bunAotRuntime.restartNow', 'Restart now')}
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={() => void handleEscapeHatchCancel()}>
                  {t(
                    'settings.experimental.bunAotRuntime.escapeHatch',
                    'Cancel & use standard runtime'
                  )}
                </Button>
                {!killSwitched && (status?.state === 'stalled' || status?.state === 'error') ? (
                  <Button onClick={() => void startDownloadAndEnable()}>
                    {t('settings.experimental.bunAotRuntime.retry', 'Retry download')}
                  </Button>
                ) : null}
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
