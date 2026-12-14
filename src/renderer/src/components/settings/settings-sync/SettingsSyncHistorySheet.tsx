import { useState } from 'react'
import { Cloud, History, Pin, RotateCcw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type {
  SettingsSyncBackupSummary,
  SettingsSyncHistoryEntry
} from '../../../../../shared/settings-sync/settings-sync-types'
import { formatSyncBytes, formatSyncDeviceLine, formatSyncTimestamp } from './settings-sync-format'

export function SettingsSyncHistorySheet({
  open,
  onOpenChange,
  loading,
  busy,
  cloudDisabled = false,
  currentClientId,
  backups,
  backupsError,
  cloudHistory,
  cloudHistoryError,
  onRetry,
  onRestoreBackup,
  onRestoreCloudRevision
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  loading: boolean
  busy: boolean
  cloudDisabled?: boolean
  currentClientId: string | null
  backups: SettingsSyncBackupSummary[]
  backupsError: string | null
  cloudHistory: SettingsSyncHistoryEntry[]
  cloudHistoryError: string | null
  onRetry: () => void
  onRestoreBackup: (backupId: string, mode: 'pause' | 'push') => Promise<void>
  onRestoreCloudRevision: (revision: number, mode: 'pause' | 'push') => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [tab, setTab] = useState<'local' | 'cloud'>('local')

  const reasonLabel = (reason: SettingsSyncBackupSummary['reason']): string => {
    switch (reason) {
      case 'pre-conflict':
        return t('settings.settingsSync.history.reasonConflict', 'Before conflict')
      case 'pre-restore':
        return t('settings.settingsSync.history.reasonRestore', 'Before restore')
      case 'manual':
        return t('settings.settingsSync.history.reasonManual', 'Manual snapshot')
      case 'pre-pull':
        return t('settings.settingsSync.history.reasonPull', 'Before cloud pull')
    }
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <SheetContent side="right">
        <div className="border-b border-border px-1 py-0.5">
          <SheetHeader>
            <SheetTitle>
              {t('settings.settingsSync.history.title', 'Backups & cloud history')}
            </SheetTitle>
            <SheetDescription>
              {t(
                'settings.settingsSync.history.description',
                'Restore a local snapshot saved before sync or roll back to a recent cloud version. Restoring always saves a fresh local backup first.'
              )}
            </SheetDescription>
            <div role="tablist" className="flex gap-1.5 pt-2">
              <Button
                type="button"
                role="tab"
                aria-selected={tab === 'local'}
                size="xs"
                variant={tab === 'local' ? 'secondary' : 'ghost'}
                onClick={() => setTab('local')}
              >
                <History aria-hidden="true" className="size-3.5" />
                {t('settings.settingsSync.history.localTab', 'Local backups ({{count}})', {
                  count: backups.length
                })}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={tab === 'cloud'}
                size="xs"
                variant={tab === 'cloud' ? 'secondary' : 'ghost'}
                onClick={() => setTab('cloud')}
              >
                <Cloud aria-hidden="true" className="size-3.5" />
                {t('settings.settingsSync.history.cloudTab', 'Cloud history ({{count}})', {
                  count: cloudHistory.length
                })}
              </Button>
            </div>
          </SheetHeader>
        </div>

        <div className="scrollbar-sleek flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
              <LoadingSpinner className="size-4" />
              {t('settings.settingsSync.history.loading', 'Loading history…')}
            </div>
          ) : tab === 'local' ? (
            <>
              {backupsError ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-text">
                  <span>{backupsError}</span>
                  <Button type="button" variant="outline" size="xs" onClick={onRetry}>
                    {t('common.retry', 'Retry')}
                  </Button>
                </div>
              ) : null}
              {backups.length === 0 && !backupsError ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  {t(
                    'settings.settingsSync.history.noBackups',
                    'No local backups saved yet. Orca automatically saves one before applying cloud changes.'
                  )}
                </p>
              ) : (
                backups.map((item) => (
                  <div
                    key={item.id}
                    className="space-y-2 rounded-lg border border-border bg-card p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-foreground">
                          {formatSyncTimestamp(item.createdAt, locale) ?? item.id}
                        </span>
                        {item.pinned ? (
                          <Badge variant="warning">
                            <Pin aria-hidden="true" className="size-3" />
                            {t('settings.settingsSync.history.pinned', 'Pinned')}
                          </Badge>
                        ) : null}
                      </div>
                      <Badge variant="compactMuted">{reasonLabel(item.reason)}</Badge>
                    </div>
                    <p className="text-2xs text-muted-foreground">
                      {t(
                        'settings.settingsSync.history.changedCount',
                        '{{count}} settings changed in that sync',
                        {
                          count: item.changedKeyCount,
                          defaultValue_one: '1 setting changed in that sync'
                        }
                      )}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => void onRestoreBackup(item.id, 'pause')}
                      >
                        <RotateCcw aria-hidden="true" className="size-3" />
                        {t('settings.settingsSync.history.restorePause', 'Restore & pause')}
                      </Button>
                      {!cloudDisabled ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => void onRestoreBackup(item.id, 'push')}
                        >
                          {t(
                            'settings.settingsSync.history.restorePush',
                            'Restore & push to cloud'
                          )}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </>
          ) : (
            <>
              {cloudHistoryError ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-text">
                  <span>{cloudHistoryError}</span>
                  <Button type="button" variant="outline" size="xs" onClick={onRetry}>
                    {t('common.retry', 'Retry')}
                  </Button>
                </div>
              ) : null}
              {cloudHistory.length === 0 && !cloudHistoryError ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  {t(
                    'settings.settingsSync.history.noCloud',
                    'No cloud revision history available yet.'
                  )}
                </p>
              ) : (
                cloudHistory.map((entry) => (
                  <div
                    key={`${entry.syncGeneration}:${entry.revision}`}
                    className="space-y-2 rounded-lg border border-border bg-card p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">
                        {formatSyncDeviceLine(
                          entry.updatedBy,
                          entry.updatedAt,
                          locale,
                          currentClientId,
                          t
                        ) ?? formatSyncTimestamp(entry.updatedAt, locale)}
                      </span>
                      <Badge variant="compactMuted">{formatSyncBytes(entry.byteSize)}</Badge>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busy || cloudDisabled}
                        onClick={() => void onRestoreCloudRevision(entry.revision, 'pause')}
                      >
                        <RotateCcw aria-hidden="true" className="size-3" />
                        {t('settings.settingsSync.history.restorePause', 'Restore & pause')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy || cloudDisabled}
                        onClick={() => void onRestoreCloudRevision(entry.revision, 'push')}
                      >
                        {t('settings.settingsSync.history.restorePush', 'Restore & push to cloud')}
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
