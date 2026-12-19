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

  const enabled = settings.experimentalBunAotRuntime === true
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
    if (next.state === 'ready') {
      await updateSettings({ experimentalBunAotRuntime: true })
    }
  }

  const handleToggle = async (checked: boolean): Promise<void> => {
    if (checked) {
      const current = await runtimeApi.getStatus()
      setStatus(current)
      if (current.state === 'ready') {
        await updateSettings({ experimentalBunAotRuntime: true })
        setDialogMode('enable')
        setDialogOpen(true)
      } else {
        void startDownloadAndEnable()
      }
      return
    }
    await updateSettings({ experimentalBunAotRuntime: false })
    if (activeInSession) {
      setDialogMode('disable')
      setDialogOpen(true)
    }
  }

  const handleEscapeHatchCancel = async (): Promise<void> => {
    const next = await runtimeApi.cancel()
    setStatus(next)
    await updateSettings({ experimentalBunAotRuntime: false })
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
    (enabled && !activeInSession && status?.state === 'ready') || (!enabled && activeInSession)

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
              {t(
                'settings.experimental.bunAotRuntime.copy',
                'Run background helpers on the native Bun AOT runtime for faster startup and lower memory use. Turn off to switch back to Electron; this experimental switch will be hidden after restart.'
              )}
            </p>
            {activeInSession ? (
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
            checked={enabled || isBusy}
            disabled={relaunching}
            onCheckedChange={(checked) => void handleToggle(checked)}
          />
        </div>

        {restartPending && !dialogOpen ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2">
            <p className="text-xs text-status-warning-text">
              {!enabled && activeInSession
                ? t(
                    'settings.experimental.bunAotRuntime.restartDisableBanner',
                    'Restart Quibo to switch back to Electron. This experimental switch will be hidden after restart.'
                  )
                : t(
                    'settings.experimental.bunAotRuntime.restartBanner',
                    'Restart Quibo to apply the runtime change.'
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
        ) : !enabled && !activeInSession && !isBusy && !dialogOpen ? (
          <div className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2">
            <p className="text-xs text-status-warning-text">
              {t(
                'settings.experimental.bunAotRuntime.hiddenOnCloseBanner',
                'This experimental switch is paused for new opt-ins and will be hidden after you close Settings.'
              )}
            </p>
          </div>
        ) : null}
      </SearchableSetting>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open && isBusy) {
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
                {status?.state === 'ready' || dialogMode === 'disable' ? (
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
                    'Quibo will switch back to the standard Electron helper runtime on restart. This experimental switch is paused for new opt-ins and will be hidden after restart.'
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

          {dialogMode === 'enable' && status && status.state !== 'ready' ? (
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
            {dialogMode === 'disable' || status?.state === 'ready' ? (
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
                {status?.state === 'stalled' || status?.state === 'error' ? (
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
