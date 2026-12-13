import { AlertCircle, AlertTriangle, Check, CloudOff, ShieldAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsSyncStatus } from '../../../../../shared/settings-sync/settings-sync-types'

export function SettingsSyncStatusBadge({
  status,
  statusReady,
  loadFailed,
  showLoadingVisual,
  connected,
  policyDisabled,
  enabled,
  allCategoriesOff
}: {
  status: SettingsSyncStatus | null
  statusReady: boolean
  loadFailed: boolean
  showLoadingVisual: boolean
  connected: boolean
  policyDisabled: boolean
  enabled: boolean
  allCategoriesOff: boolean
}): React.JSX.Element | null {
  const t = useTranslate()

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
    return null
  }
  if (policyDisabled) {
    return (
      <Badge variant="compactMuted">
        <ShieldAlert aria-hidden="true" className="size-3" />
        {t('settings.settingsSync.badge.policyDisabled', 'Managed by team')}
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
  if (status.state === 'has-conflicts') {
    const conflictCount = status.pendingConflicts?.items.length ?? 0
    return (
      <Badge variant="warning">
        <AlertTriangle aria-hidden="true" className="size-3" />
        {conflictCount > 0
          ? t('settings.settingsSync.badge.conflictsCount', '{{count}} conflicts', {
              count: conflictCount,
              defaultValue_one: '1 conflict'
            })
          : t('settings.settingsSync.badge.conflicts', 'Conflicts')}
      </Badge>
    )
  }
  if (status.state === 'cleared-remotely') {
    return (
      <Badge variant="warning">
        <CloudOff aria-hidden="true" className="size-3" />
        {t('settings.settingsSync.badge.clearedRemotely', 'Turned off remotely')}
      </Badge>
    )
  }
  if (!enabled) {
    return <Badge variant="compactMuted">{t('settings.settingsSync.badge.off', 'Off')}</Badge>
  }
  if (status.state === 'paused' || allCategoriesOff) {
    return <Badge variant="warning">{t('settings.settingsSync.badge.paused', 'Paused')}</Badge>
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
    <Badge variant="success">
      <Check aria-hidden="true" className="size-3" />
      {t('settings.settingsSync.badge.synced', 'Synced')}
    </Badge>
  )
}
