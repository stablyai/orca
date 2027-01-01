import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { BunAotRuntimeDownloadDialog } from '@/components/settings/advanced/BunAotRuntimeDownloadDialog'
import {
  BunAotRuntimeDownloadError,
  BunAotRuntimeRestartBanner,
  BunAotRuntimeStatusLine
} from '@/components/settings/advanced/BunAotRuntimeStatusLines'
import {
  useBunAotRuntimeActions,
  type UpdateSettings
} from '@/components/settings/advanced/use-bun-aot-runtime-actions'
import type {
  BunAotRuntimeApi,
  BunAotRuntimeSession
} from '@/components/settings/advanced/use-bun-aot-runtime-session'
import { SearchableSetting } from '@/components/settings/section-layout/SearchableSetting'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'

export function BunAotRuntimeSettingRow({
  runtimeApi,
  session,
  activeInSession,
  keywords,
  settings,
  updateSettings
}: {
  runtimeApi: BunAotRuntimeApi
  session: BunAotRuntimeSession
  activeInSession: boolean
  keywords: string[] | undefined
  settings: GlobalSettings
  updateSettings: UpdateSettings
}): React.JSX.Element {
  const t = useTranslate()
  const { status, dialogOpen, setDialogOpen, dialogMode, relaunching } = session
  const { view, toggle, stayOnStandard, retryDownload, cancelDownload, relaunch } =
    useBunAotRuntimeActions(runtimeApi, session, activeInSession, settings, updateSettings)
  const { enabled, busy, killSwitched, downloadError } = view

  return (
    <>
      <SearchableSetting
        title={t('settings.experimental.bunAotRuntime.title', 'Bun AOT runtime')}
        description={t(
          'settings.experimental.bunAotRuntime.description',
          'Download a native runtime for faster startup and lower memory use.'
        )}
        keywords={keywords}
        className="space-y-3 py-3"
        id="experimental-bun-aot-runtime"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 shrink space-y-1">
            <Label>{t('settings.experimental.bunAotRuntime.title', 'Bun AOT runtime')}</Label>
            <p className="text-xs text-muted-foreground">
              {view.bundled
                ? t(
                    'settings.experimental.bunAotRuntime.bundledCopy',
                    'Run background helpers on the bundled native Bun AOT runtime for faster startup and lower memory use. Restart to apply. Turn off to switch back to Electron.'
                  )
                : t(
                    'settings.experimental.bunAotRuntime.copy',
                    'Download Bun AOT (~88 MB) to start background helpers faster and use less memory. Restart to apply. Turn off to switch back to Electron.'
                  )}
            </p>
            <BunAotRuntimeStatusLine
              killSwitched={killSwitched}
              disabledAfterFailure={view.disabledAfterFailure}
              activeInSession={activeInSession}
              failure={status?.state === 'error' ? status.error : null}
            />
            {view.canStayOnStandard ? (
              <div className="pt-1">
                <Button size="sm" variant="outline" onClick={() => void stayOnStandard()}>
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
            checked={enabled || busy}
            disabled={relaunching || killSwitched}
            onCheckedChange={(checked) => void toggle(checked)}
          />
        </div>

        {!dialogOpen && downloadError ? (
          <BunAotRuntimeDownloadError error={downloadError} onRetry={() => void retryDownload()} />
        ) : null}

        {view.restartPending && !dialogOpen ? (
          <BunAotRuntimeRestartBanner
            relaunching={relaunching}
            onRelaunch={() => void relaunch()}
          />
        ) : null}
      </SearchableSetting>

      <BunAotRuntimeDownloadDialog
        open={dialogOpen}
        mode={dialogMode}
        status={status}
        killSwitched={killSwitched}
        isBusy={busy}
        relaunching={relaunching}
        onOpenChange={setDialogOpen}
        onCancelDownload={() => void cancelDownload()}
        onRetryDownload={() => void retryDownload()}
        onRelaunch={() => void relaunch()}
      />
    </>
  )
}
