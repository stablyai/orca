import { AlertCircle, Check, Cloud, CloudOff, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  OrcaSignInButton,
  OrcaSignInWaitNotice
} from '@/components/orca-profiles/OrcaSignInProgress'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import type { SettingsSyncStatus } from '../../../../../shared/settings-sync/settings-sync-types'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { formatSyncDeviceLine, formatSyncTimestamp } from './settings-sync-format'
import { useDelayedFlag, type SettingsSyncBusyAction } from './use-settings-sync-pane-state'

export function SettingsSyncStatusCard({
  authStatus,
  status,
  statusReady,
  isLoadingStatus,
  loadFailed,
  connected,
  canConnect,
  enabled,
  isBusy,
  busyAction,
  allCategoriesOff,
  onRetryLoad,
  onSyncNow,
  onEnable,
  onDisable
}: {
  authStatus: OrcaProfileAuthStatus | null
  status: SettingsSyncStatus | null
  statusReady: boolean
  isLoadingStatus: boolean
  loadFailed: boolean
  connected: boolean
  canConnect: boolean
  enabled: boolean
  isBusy: boolean
  busyAction: SettingsSyncBusyAction
  allCategoriesOff: boolean
  onRetryLoad: () => void
  onSyncNow: () => void
  onEnable: () => void
  onDisable: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()

  const showLoadingVisual = useDelayedFlag(isLoadingStatus, 200)
  const showSyncSpinner = useDelayedFlag(busyAction === 'sync' || status?.state === 'syncing')
  const showEnableSpinner = useDelayedFlag(busyAction === 'enable')

  const lastSyncedTimestamp = formatSyncTimestamp(status?.lastSyncedAt, locale)
  const lastSyncedLine = lastSyncedTimestamp
    ? t('settings.settingsSync.lastSyncedAt', 'Last synced {{time}}', {
        time: lastSyncedTimestamp
      })
    : null
  const remoteDeviceLine = status
    ? formatSyncDeviceLine(status.lastRemoteUpdatedBy, status.lastRemoteUpdatedAt, locale)
    : null

  const statusBadge = (() => {
    if (!statusReady || !status) {
      if (loadFailed) {
        return (
          <Badge variant="destructive">
            <AlertCircle aria-hidden="true" className="size-3" />
            {t('settings.settingsSync.badge.error', 'Sync error')}
          </Badge>
        )
      }
      if (!showLoadingVisual) {
        return null
      }
      return (
        <Badge variant="compactMuted">
          <LoadingSpinner className="size-3" />
          {t('settings.settingsSync.badge.loading', 'Checking…')}
        </Badge>
      )
    }
    if (!connected) {
      return (
        <Badge variant="compactMuted">
          {t('settings.settingsSync.badge.signInRequired', 'Orca account required')}
        </Badge>
      )
    }
    if (status.state === 'syncing') {
      return (
        <Badge variant="compactMuted">
          <LoadingSpinner className="size-3" />
          {t('settings.settingsSync.badge.syncing', 'Syncing…')}
        </Badge>
      )
    }
    if (!enabled) {
      return <Badge variant="compactMuted">{t('settings.settingsSync.badge.off', 'Off')}</Badge>
    }
    if (status.state === 'offline') {
      return (
        <Badge variant="compactMuted">
          <CloudOff aria-hidden="true" className="size-3" />
          {t('settings.settingsSync.badge.offline', 'Offline')}
        </Badge>
      )
    }
    if (status.state === 'error') {
      return (
        <Badge variant="destructive">
          <AlertCircle aria-hidden="true" className="size-3" />
          {t('settings.settingsSync.badge.error', 'Sync error')}
        </Badge>
      )
    }
    return (
      <Badge variant="compactMuted">
        <Check aria-hidden="true" className="size-3" />
        {t('settings.settingsSync.badge.synced', 'On')}
      </Badge>
    )
  })()

  const accountEmail = (status?.accountEmail ?? authStatus?.cloud?.email ?? '').trim()
  const subtitleLine = (() => {
    if (!statusReady || !status) {
      if (loadFailed) {
        return t('settings.settingsSync.loadError', 'Could not load Settings Sync status.')
      }
      return showLoadingVisual
        ? t('settings.settingsSync.loadingLine', 'Checking your Settings Sync status…')
        : '\u00A0'
    }
    if (!connected) {
      if (!canConnect) {
        return t(
          'auto.components.settings.orcaAccount.unavailable',
          'Orca sign-in is unavailable in this build.'
        )
      }
      return t(
        'settings.settingsSync.accountRequiredLine',
        'Sign in to an Orca account to sync portable preferences across computers.'
      )
    }
    if (enabled) {
      return [
        accountEmail || null,
        status.lastSyncedRevision
          ? t('settings.settingsSync.revision', 'Rev {{rev}}', {
              rev: status.lastSyncedRevision
            })
          : null
      ]
        .filter(Boolean)
        .join(' · ')
    }
    if (accountEmail) {
      return t(
        'settings.settingsSync.readyLine',
        'Signed in as {{email}}. Turn on Settings Sync to align portable preferences across computers.',
        { email: accountEmail }
      )
    }
    return t(
      'settings.settingsSync.readyLineNoEmail',
      'Turn on Settings Sync to align portable preferences across computers.'
    )
  })()

  return (
    <SettingsGroup bodyClassName="py-4">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Cloud aria-hidden="true" className="size-5" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-foreground">
                {t('settings.settingsSync.headerTitle', 'Orca Settings Sync')}
              </p>
              {statusBadge}
            </div>
            <p className="text-xs text-muted-foreground">{subtitleLine}</p>
            {statusReady && connected && enabled && (lastSyncedLine || remoteDeviceLine) ? (
              <p className="text-2xs text-muted-foreground">
                {[
                  lastSyncedLine,
                  remoteDeviceLine
                    ? t('settings.settingsSync.lastUpdatedBy', 'Cloud copy: {{device}}', {
                        device: remoteDeviceLine
                      })
                    : null
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!statusReady ? (
              loadFailed ? (
                <Button type="button" variant="outline" size="sm" onClick={onRetryLoad}>
                  {t('common.retry', 'Retry')}
                </Button>
              ) : null
            ) : !connected ? (
              <OrcaSignInButton size="sm" disabled={!canConnect}>
                {authStatus?.state === 'reconnect-required'
                  ? t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')
                  : t('auto.components.settings.orcaAccount.signIn', 'Sign in to Orca')}
              </OrcaSignInButton>
            ) : enabled ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isBusy || allCategoriesOff}
                  onClick={onSyncNow}
                >
                  {showSyncSpinner ? (
                    <LoadingSpinner className="size-3.5" />
                  ) : (
                    <RefreshCw aria-hidden="true" className="size-3.5" />
                  )}
                  {t('settings.settingsSync.syncNow', 'Sync now')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isBusy}
                  onClick={onDisable}
                >
                  {t('settings.settingsSync.turnOff', 'Turn off')}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={isBusy || allCategoriesOff}
                onClick={onEnable}
              >
                {showEnableSpinner ? (
                  <LoadingSpinner className="size-3.5" />
                ) : (
                  <Cloud aria-hidden="true" className="size-3.5" />
                )}
                {t('settings.settingsSync.turnOn', 'Turn on Settings Sync')}
              </Button>
            )}
          </div>
          {statusReady && !connected ? <OrcaSignInWaitNotice className="basis-full" /> : null}
        </div>

        {statusReady && status && connected && status.errorMessage ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2 text-foreground">
              <AlertCircle aria-hidden="true" className="size-4 shrink-0 text-destructive" />
              <span className="wrap-anywhere">{status.errorMessage}</span>
            </div>
            {enabled && !allCategoriesOff ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy}
                onClick={onSyncNow}
              >
                {t('common.retry', 'Retry')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsGroup>
  )
}
