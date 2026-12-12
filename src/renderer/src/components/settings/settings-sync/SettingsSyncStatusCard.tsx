import { AlertCircle, AlertTriangle, Cloud, CloudOff, FileCode2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  OrcaSignInButton,
  OrcaSignInWaitNotice
} from '@/components/orca-profiles/OrcaSignInProgress'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import type { SettingsSyncStatus } from '../../../../../shared/settings-sync/settings-sync-types'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { formatSyncDeviceLine, formatSyncTimestamp } from './settings-sync-format'
import { SettingsSyncStatusBadge } from './SettingsSyncStatusBadge'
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
  onDisable,
  onOpenConflicts,
  onOpenInspect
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
  onOpenConflicts: () => void
  onOpenInspect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()

  const showLoadingVisual = useDelayedFlag(isLoadingStatus, 200)
  const showSyncSpinner = useDelayedFlag(busyAction === 'sync' || status?.state === 'syncing')
  const showEnableSpinner = useDelayedFlag(busyAction === 'enable')

  const lastSyncedTimestamp = formatSyncTimestamp(status?.lastSyncedAt, locale)
  const lastSyncedLine = lastSyncedTimestamp
    ? t('settings.settingsSync.lastSyncedAt', 'Last synced {{time}}', { time: lastSyncedTimestamp })
    : null
  const remoteDeviceLine = status
    ? formatSyncDeviceLine(
        status.lastRemoteUpdatedBy,
        status.lastRemoteUpdatedAt,
        locale,
        status.clientId,
        t
      )
    : null

  const policyDisabled =
    status?.state === 'policy-disabled' || status?.disabledByTeamPolicy === true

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
    if (policyDisabled) {
      return t(
        'settings.settingsSync.policyDisabledLine',
        'Settings Sync is turned off by your organization’s team policy.'
      )
    }
    if (enabled) {
      return (
        accountEmail || t('settings.settingsSync.enabledLine', 'Syncing with your Orca account.')
      )
    }
    if (accountEmail) {
      return t(
        'settings.settingsSync.readyLine',
        'Signed in as {{email}}. Turn on Settings Sync to keep portable preferences aligned across computers.',
        { email: accountEmail }
      )
    }
    return t(
      'settings.settingsSync.readyLineNoEmail',
      'Turn on Settings Sync to keep portable preferences aligned across computers.'
    )
  })()

  const isOffline = status?.state === 'offline'
  const isSizeError =
    status?.errorCode === 'payload_too_large' ||
    status?.errorCode === 'payload_too_many_keys' ||
    status?.errorCode === 'payload_too_many_nodes'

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
              <SettingsSyncStatusBadge
                status={status}
                statusReady={statusReady}
                loadFailed={loadFailed}
                showLoadingVisual={showLoadingVisual}
                connected={connected}
                policyDisabled={policyDisabled}
                enabled={enabled}
                allCategoriesOff={allCategoriesOff}
              />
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
            ) : policyDisabled ? null : enabled ? (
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

        {statusReady &&
        status &&
        connected &&
        !enabled &&
        !policyDisabled &&
        status.cloudSnapshotAvailable ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium text-foreground">
                {t(
                  'settings.settingsSync.cloudFoundTitle',
                  'Synced settings found in your Orca account'
                )}
              </p>
              <p className="text-muted-foreground">
                {formatSyncDeviceLine(
                  status.cloudSnapshotUpdatedBy,
                  status.cloudSnapshotUpdatedAt,
                  locale,
                  status.clientId,
                  t
                ) ??
                  t(
                    'settings.settingsSync.cloudFoundDesc',
                    'Review and bring over your portable settings from Orca Cloud.'
                  )}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isBusy || allCategoriesOff}
              onClick={onEnable}
            >
              {t('settings.settingsSync.reviewAndTurnOn', 'Review & turn on')}
            </Button>
          </div>
        ) : null}

        {statusReady && status && connected && status.pendingConflicts ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-status-warning-border bg-status-warning-background px-3.5 py-2.5 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2 text-status-warning-text">
              <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
              <span>
                {t(
                  'settings.settingsSync.conflictsBanner',
                  '{{count}} setting conflicts need your choice before syncing can continue.',
                  {
                    count: status.pendingConflicts.items.length,
                    defaultValue_one:
                      '1 setting conflict needs your choice before syncing can continue.'
                  }
                )}
              </span>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={onOpenConflicts}>
              {t('settings.settingsSync.reviewConflicts', 'Review conflicts')}
            </Button>
          </div>
        ) : null}

        {statusReady && status && connected && status.errorMessage ? (
          <div
            role={isOffline ? 'status' : 'alert'}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2 text-foreground">
              {isOffline ? (
                <CloudOff aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <AlertCircle aria-hidden="true" className="size-4 shrink-0 text-destructive" />
              )}
              <span className="wrap-anywhere">{status.errorMessage}</span>
            </div>
            {status.errorCode === 'auth_required' ? (
              <OrcaSignInButton size="sm">
                {t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')}
              </OrcaSignInButton>
            ) : status.errorCode === 'upgrade_required' ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  useAppStore.getState().openSettingsTarget({ pane: 'general', repoId: null })
                }
              >
                {t('settings.settingsSync.checkUpdates', 'Check for updates')}
              </Button>
            ) : isSizeError ? (
              <Button type="button" variant="outline" size="sm" onClick={onOpenInspect}>
                <FileCode2 aria-hidden="true" className="size-3.5" />
                {t('settings.settingsSync.inspectButton', 'Inspect synced data')}
              </Button>
            ) : enabled && !allCategoriesOff && !policyDisabled ? (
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
