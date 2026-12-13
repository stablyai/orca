import { useId } from 'react'
import { ChevronRight, Cloud, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  OrcaSignInButton,
  OrcaSignInWaitNotice
} from '@/components/orca-profiles/OrcaSignInProgress'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import type { SettingsSyncStatus } from '../../../../../shared/settings-sync/settings-sync-types'
import { SETTINGS_GROUP_ROW_BLEED_CLASS, SettingsGroup } from '../section-layout/SettingsGroup'
import { formatSyncPlatform, formatSyncTimestamp } from './settings-sync-format'
import { SettingsSyncStatusBadge } from './SettingsSyncStatusBadge'
import { useDelayedFlag, type SettingsSyncBusyAction } from './use-settings-sync-pane-state'

export function SettingsSyncStatusCard({
  pickedHostName,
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
  canExpand,
  expanded,
  forceExpanded,
  onToggleExpand,
  onRetryLoad,
  onSyncNow,
  onEnable,
  onOpenConflicts,
  children
}: {
  pickedHostName: string | null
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
  canExpand: boolean
  expanded: boolean
  forceExpanded: boolean
  onToggleExpand: () => void
  onRetryLoad: () => void
  onSyncNow: () => void
  onEnable: () => void
  onOpenConflicts: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const detailsId = useId()

  const showLoadingVisual = useDelayedFlag(isLoadingStatus, 200)
  const showSyncSpinner = useDelayedFlag(busyAction === 'sync' || status?.state === 'syncing')
  const showEnableSpinner = useDelayedFlag(busyAction === 'enable')

  const lastSyncedTimestamp = formatSyncTimestamp(status?.lastSyncedAt, locale)
  const lastSyncedLine = lastSyncedTimestamp
    ? t('settings.settingsSync.lastSyncedAt', 'Last synced {{time}}', { time: lastSyncedTimestamp })
    : null

  const policyDisabled =
    status?.state === 'policy-disabled' || status?.disabledByTeamPolicy === true
  const accountEmail = (status?.accountEmail ?? authStatus?.cloud?.email ?? '').trim()
  const hasCloudFound =
    statusReady &&
    Boolean(status) &&
    connected &&
    !enabled &&
    !policyDisabled &&
    Boolean(status?.cloudSnapshotAvailable)
  const hasConflicts =
    statusReady && Boolean(status) && connected && Boolean(status?.pendingConflicts)
  const hasError = statusReady && Boolean(status) && connected && Boolean(status?.errorMessage)

  const cloudSourceName = (() => {
    const by = status?.cloudSnapshotUpdatedBy
    const machine = by?.machineLabel?.trim()
    if (machine) {
      return machine
    }
    return formatSyncPlatform(by?.platform ?? null)
  })()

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
      return t('settings.settingsSync.accountRequiredLine', 'Sync your settings across computers.')
    }
    if (policyDisabled) {
      return t(
        'settings.settingsSync.policyDisabledLine',
        'Turned off by your organization’s team policy.'
      )
    }
    if (hasConflicts) {
      return t(
        'settings.settingsSync.conflictsSubtitle',
        'Sync paused until you resolve these conflicts.'
      )
    }
    if (hasError && status.errorMessage) {
      return status.errorMessage
    }
    if (hasCloudFound) {
      return cloudSourceName
        ? t(
            'settings.settingsSync.cloudFoundSubtitleNamed',
            'Cloud settings available from {{device}}.',
            { device: cloudSourceName }
          )
        : t(
            'settings.settingsSync.cloudFoundSubtitle',
            'Cloud settings available in your Orca account.'
          )
    }
    if (enabled) {
      const parts = [
        accountEmail || t('settings.settingsSync.enabledLine', 'Syncing with your Orca account.'),
        lastSyncedLine
      ].filter(Boolean)
      return parts.join(' · ')
    }
    if (accountEmail) {
      return t('settings.settingsSync.readyLine', '{{email}} · Ready to sync.', {
        email: accountEmail
      })
    }
    return t('settings.settingsSync.readyLineNoEmail', 'Ready to sync across computers.')
  })()

  const canToggleExpand = canExpand && !forceExpanded
  const isDestructiveSubtitle = hasError && status?.state !== 'offline'

  const headerIdentity = (
    <>
      <div
        className={cn(
          'flex size-10 shrink-0 items-center justify-center rounded-lg',
          connected && enabled && !policyDisabled
            ? 'bg-muted/70 text-foreground'
            : 'bg-muted/50 text-muted-foreground'
        )}
      >
        <Cloud aria-hidden="true" className="size-4" />
      </div>

      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-settings-heading font-semibold text-foreground">
            {t('settings.settingsSync.headerTitle', 'Orca Settings Sync')}
          </span>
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
        <p
          role={hasConflicts || hasError ? 'status' : undefined}
          className={cn(
            'text-settings-detail wrap-anywhere',
            isDestructiveSubtitle ? 'text-destructive' : 'text-muted-foreground'
          )}
        >
          {subtitleLine}
        </p>
      </div>
    </>
  )

  const primaryAction = (() => {
    if (!statusReady) {
      return loadFailed ? (
        <Button type="button" variant="outline" size="sm" onClick={onRetryLoad}>
          {t('common.retry', 'Retry')}
        </Button>
      ) : null
    }
    if (!connected) {
      return (
        <OrcaSignInButton size="sm" disabled={!canConnect}>
          {authStatus?.state === 'reconnect-required'
            ? t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')
            : t('auto.components.settings.orcaAccount.signIn', 'Sign in to Orca')}
        </OrcaSignInButton>
      )
    }
    if (policyDisabled) {
      return null
    }
    if (hasConflicts) {
      return (
        <Button type="button" size="sm" disabled={isBusy} onClick={onOpenConflicts}>
          {t('settings.settingsSync.reviewConflicts', 'Review conflicts')}
        </Button>
      )
    }
    if (hasError && status?.errorCode === 'auth_required') {
      return (
        <OrcaSignInButton size="sm">
          {t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')}
        </OrcaSignInButton>
      )
    }
    if (hasError && status?.errorCode === 'upgrade_required') {
      return (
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
      )
    }
    if (hasError && enabled && !allCategoriesOff) {
      return (
        <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onSyncNow}>
          {showSyncSpinner ? (
            <LoadingSpinner className="size-3.5" />
          ) : (
            <RefreshCw aria-hidden="true" className="size-3.5" />
          )}
          {t('common.retry', 'Retry')}
        </Button>
      )
    }
    if (enabled) {
      return (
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
      )
    }
    return (
      <Button type="button" size="sm" disabled={isBusy || allCategoriesOff} onClick={onEnable}>
        {showEnableSpinner ? (
          <LoadingSpinner className="size-3.5" />
        ) : (
          <Cloud aria-hidden="true" className="size-3.5" />
        )}
        {hasCloudFound
          ? t('settings.settingsSync.reviewAndTurnOn', 'Review & turn on')
          : t('settings.settingsSync.turnOn', 'Turn on')}
      </Button>
    )
  })()

  return (
    <SettingsGroup>
      <div
        className={cn(SETTINGS_GROUP_ROW_BLEED_CLASS, 'flex flex-wrap items-center gap-2 py-2.5')}
      >
        {canToggleExpand ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={onToggleExpand}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {headerIdentity}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-3.5 px-2 py-1.5">
            {headerIdentity}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1.5 pr-1">
          {primaryAction}
          {canToggleExpand ? (
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={onToggleExpand}
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'size-4 transition-transform duration-200 ease-out motion-reduce:transition-none',
                  expanded && 'rotate-90'
                )}
              />
            </button>
          ) : null}
        </div>
      </div>

      {statusReady && !connected ? (
        <div className="pb-3 empty:hidden">
          <OrcaSignInWaitNotice />
        </div>
      ) : null}

      {pickedHostName ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border py-2.5 text-settings-detail text-muted-foreground">
          <span
            data-setting-scope="this-computer"
            className="inline-flex shrink-0 items-center rounded-full border border-border/50 bg-muted/40 px-1.5 py-0.5 text-3xs font-medium leading-none text-foreground"
          >
            {t('components.settings.hostScope.thisComputer', 'This computer')}
          </span>
          <span>
            {t(
              'settings.settingsSync.remoteHostNotice',
              'Settings Sync applies to this computer’s local Orca profile, not {{host}}.',
              { host: pickedHostName }
            )}
          </span>
        </div>
      ) : null}

      {canExpand ? (
        <Collapse id={detailsId} open={expanded} keepMounted>
          {children}
        </Collapse>
      ) : null}
    </SettingsGroup>
  )
}
