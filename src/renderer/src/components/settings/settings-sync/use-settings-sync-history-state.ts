import { useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SettingsSyncActionResult,
  SettingsSyncBackupSummary,
  SettingsSyncHistoryEntry,
  SettingsSyncStatus
} from '../../../../../shared/settings-sync/settings-sync-types'
import type { SettingsSyncApi } from '../../../../../preload/api/preferences/settings-sync-api'

async function loadSyncHistoryLists(args: {
  api: SettingsSyncApi
  reqId: number
  historyReqIdRef: RefObject<number>
  mountedRef: RefObject<boolean>
  localLoadError: string
  cloudLoadError: string
  setHistoryLoading: (loading: boolean) => void
  setBackups: (items: SettingsSyncBackupSummary[]) => void
  setBackupsError: (err: string | null) => void
  setCloudHistory: (items: SettingsSyncHistoryEntry[]) => void
  setCloudHistoryError: (err: string | null) => void
}): Promise<void> {
  args.setHistoryLoading(true)
  args.setBackupsError(null)
  args.setCloudHistoryError(null)
  try {
    const [localResult, remoteResult] = await Promise.allSettled([
      args.api.listBackups(),
      args.api.listCloudHistory()
    ])
    if (!args.mountedRef.current || args.historyReqIdRef.current !== args.reqId) {
      return
    }
    if (localResult.status === 'fulfilled') {
      args.setBackups(localResult.value)
    } else {
      args.setBackupsError(args.localLoadError)
    }
    if (remoteResult.status === 'fulfilled') {
      args.setCloudHistory(remoteResult.value)
    } else {
      args.setCloudHistoryError(args.cloudLoadError)
    }
  } finally {
    if (args.mountedRef.current && args.historyReqIdRef.current === args.reqId) {
      args.setHistoryLoading(false)
    }
  }
}

export function useSettingsSyncHistoryState(args: {
  api: SettingsSyncApi | undefined
  isFixture: boolean
  mountedRef: RefObject<boolean>
  fallbackError: string
  applyAuthoritativeStatus: (next: SettingsSyncStatus) => void
  runToastAction: (
    action: 'restore',
    invoke: () => Promise<SettingsSyncActionResult>,
    successMessage?: string
  ) => Promise<boolean>
}) {
  const { api, isFixture, mountedRef, fallbackError, applyAuthoritativeStatus, runToastAction } =
    args
  const t = useTranslate()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [backups, setBackups] = useState<SettingsSyncBackupSummary[]>([])
  const [backupsError, setBackupsError] = useState<string | null>(null)
  const [cloudHistory, setCloudHistory] = useState<SettingsSyncHistoryEntry[]>([])
  const [cloudHistoryError, setCloudHistoryError] = useState<string | null>(null)
  const historyReqIdRef = useRef(0)

  const openHistory = async (): Promise<void> => {
    setHistoryOpen(true)
    if (isFixture || !api) {
      return
    }
    const reqId = historyReqIdRef.current + 1
    historyReqIdRef.current = reqId
    await loadSyncHistoryLists({
      api,
      reqId,
      historyReqIdRef,
      mountedRef,
      localLoadError: t(
        'settings.settingsSync.history.localLoadError',
        'Could not load local backups.'
      ),
      cloudLoadError: t(
        'settings.settingsSync.history.cloudLoadError',
        'Could not load cloud revision history. Check your connection and try again.'
      ),
      setHistoryLoading,
      setBackups,
      setBackupsError,
      setCloudHistory,
      setCloudHistoryError
    })
  }

  const runRestoreBackup = async (backupId: string, mode: 'pause' | 'push'): Promise<void> => {
    const ok = await runToastAction(
      'restore',
      () => api!.restoreBackup({ backupId, mode }),
      mode === 'push'
        ? t('settings.settingsSync.toast.restoredPush', 'Backup restored and pushed to cloud')
        : t('settings.settingsSync.toast.restoredPause', 'Backup restored and sync paused here')
    )
    if (ok && mountedRef.current) {
      setHistoryOpen(false)
    }
  }

  const runRestoreCloudRevision = async (
    revision: number,
    mode: 'pause' | 'push'
  ): Promise<void> => {
    const ok = await runToastAction(
      'restore',
      () => api!.restoreCloudRevision({ revision, mode }),
      mode === 'push'
        ? t('settings.settingsSync.toast.restoredPush', 'Backup restored and pushed to cloud')
        : t('settings.settingsSync.toast.restoredPause', 'Backup restored and sync paused here')
    )
    if (ok && mountedRef.current) {
      setHistoryOpen(false)
    }
  }

  const runSetIgnoredKeys = async (keys: string[]): Promise<void> => {
    if (!api) {
      return
    }
    try {
      const res = await api.setIgnoredKeys(keys)
      if (mountedRef.current) {
        applyAuthoritativeStatus(res.status)
      }
    } catch {
      if (mountedRef.current) {
        toast.error(fallbackError)
      }
    }
  }

  const runSetDeviceLabel = async (label: string | null): Promise<void> => {
    if (!api) {
      return
    }
    try {
      const res = await api.setDeviceLabel(label)
      if (mountedRef.current) {
        applyAuthoritativeStatus(res.status)
        toast.success(t('settings.settingsSync.toast.deviceLabelSaved', 'Device label saved'))
      }
    } catch {
      if (mountedRef.current) {
        toast.error(fallbackError)
      }
    }
  }

  return {
    historyOpen,
    setHistoryOpen,
    historyLoading,
    backups,
    backupsError,
    cloudHistory,
    cloudHistoryError,
    openHistory,
    runRestoreBackup,
    runRestoreCloudRevision,
    runSetIgnoredKeys,
    runSetDeviceLabel
  }
}
