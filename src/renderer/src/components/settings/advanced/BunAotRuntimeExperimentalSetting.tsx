import { useEffect, useRef, useState } from 'react'
import { RotateCw } from 'lucide-react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { BunAotRuntimeStatus } from '#shared/runtime/bun-aot-runtime-contract'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { BunAotRuntimeDownloadDialog } from './BunAotRuntimeDownloadDialog'
import { getExperimentalSearchEntry } from './experimental-search'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

/** A slow download must not hold back a restart the user asked for. */
const RESTART_WAIT_MS = 60_000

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
  const installing = useRef<symbol | null>(null)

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
        // A replacement core can report an interrupted download. Dismiss without cancelling,
        // unless this window has already started a new one.
        if (next.state === 'not-installed' && !next.killSwitched && !installing.current) {
          setDialogOpen(false)
        }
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

  const startDownload = async (persistOptIn: boolean): Promise<void> => {
    setDialogMode('enable')
    setDialogOpen(true)
    const attempt = Symbol('install')
    installing.current = attempt
    const next = await runtimeApi.install().catch(() => null)
    const latest = installing.current === attempt
    if (latest) {
      installing.current = null
    }
    if (!next) {
      return
    }
    setStatus(next)
    if (latest && next.state === 'not-installed' && !next.killSwitched) {
      setDialogOpen(false)
    }
    // Turned off meanwhile: that choice is newer.
    if (latest && persistOptIn && next.state === 'ready' && !next.killSwitched) {
      await updateSettings({
        experimentalBunAotRuntime: true,
        experimentalBunAotRuntimeOptOut: false
      })
    }
  }

  const shouldPersistManualOptInOnRetry =
    settings.experimentalBunAotRuntime === true || status?.enrolledByRollout !== true

  const handleToggle = async (checked: boolean): Promise<void> => {
    if (checked) {
      const current = await runtimeApi.getStatus()
      setStatus(current)
      if (current.killSwitched) {
        return
      }
      const persistManualOptIn =
        settings.experimentalBunAotRuntime === true || current.enrolledByRollout !== true
      if (current.state === 'ready' || current.bundled) {
        const next = current.disabledAfterFailure ? await runtimeApi.install() : current
        setStatus(next)
        if (next.state !== 'ready' || next.killSwitched) {
          return
        }
        if (persistManualOptIn) {
          await updateSettings({
            experimentalBunAotRuntime: true,
            experimentalBunAotRuntimeOptOut: false
          })
        } else if (settings.experimentalBunAotRuntimeOptOut === true) {
          await updateSettings({ experimentalBunAotRuntimeOptOut: false })
        }
        if (!activeInSession) {
          setDialogMode('enable')
          setDialogOpen(true)
        }
      } else {
        void startDownload(persistManualOptIn)
      }
      return
    }
    installing.current = null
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
    installing.current = null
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
      if (effectiveEnabled) {
        // Resolves once the terminal daemon's runtime is here too, so this restart applies all of it.
        await Promise.race([
          runtimeApi.install().catch(() => null),
          new Promise((resolve) => setTimeout(resolve, RESTART_WAIT_MS))
        ])
      }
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
                {status?.state === 'error' && status.error
                  ? status.error
                  : t(
                      'settings.experimental.bunAotRuntime.disabledAfterFailure',
                      'Automatically paused for this version after a helper startup failure. Toggle on to retry.'
                    )}
              </p>
            ) : activeInSession ? (
              <p className="text-xs text-status-success">
                {t('settings.experimental.bunAotRuntime.active', 'Active in this session.')}
              </p>
            ) : null}
            {settings.experimentalBunAotRuntimeOptOut !== true &&
            (killSwitched ||
              (disabledAfterFailure &&
                (settings.experimentalBunAotRuntime === true ||
                  status?.enrolledByRollout === true))) ? (
              <div className="pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void updateSettings({
                      experimentalBunAotRuntime: false,
                      experimentalBunAotRuntimeOptOut: true
                    })
                  }
                >
                  {t(
                    'settings.experimental.bunAotRuntime.stayOnStandard',
                    'Stay on standard runtime'
                  )}
                </Button>
              </div>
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
              onClick={() => void startDownload(shouldPersistManualOptInOnRetry)}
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

      <BunAotRuntimeDownloadDialog
        open={dialogOpen}
        mode={dialogMode}
        status={status}
        killSwitched={killSwitched}
        isBusy={isBusy}
        relaunching={relaunching}
        onOpenChange={setDialogOpen}
        onCancelDownload={() => void handleEscapeHatchCancel()}
        onRetryDownload={() => void startDownload(shouldPersistManualOptInOnRetry)}
        onRelaunch={() => void handleRelaunch()}
      />
    </>
  )
}
