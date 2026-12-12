import { useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SettingsSyncActionResult,
  SettingsSyncBackupSummary,
  SettingsSyncHistoryEntry,
  SettingsSyncInspectResult,
  SettingsSyncStatus
} from '../../../../../shared/settings-sync/settings-sync-types'
import type { SettingsSyncApi } from '../../../../../preload/api/preferences/settings-sync-api'

export function useSettingsSyncHistoryAndInspect(args: {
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
  const [inspectOpen, setInspectOpen] = useState(false)
  const [inspectLoading, setInspectLoading] = useState(false)
  const [inspectData, setInspectData] = useState<SettingsSyncInspectResult | null>(null)
  const historyReqIdRef = useRef(0)
  const inspectReqIdRef = useRef(0)

  const openHistory = async (): Promise<void> => {
    setHistoryOpen(true)
    if (isFixture || !api) {
      return
    }
    const reqId = historyReqIdRef.current + 1
    historyReqIdRef.current = reqId
    setHistoryLoading(true)
    setBackupsError(null)
    setCloudHistoryError(null)
    try {
      const [localResult, remoteResult] = await Promise.allSettled([
        api.listBackups(),
        api.listCloudHistory()
      ])
      if (!mountedRef.current || historyReqIdRef.current !== reqId) {
        return
      }
      if (localResult.status === 'fulfilled') {
        setBackups(localResult.value)
      } else {
        setBackupsError(
          t('settings.settingsSync.history.localLoadError', 'Could not load local backups.')
        )
      }
      if (remoteResult.status === 'fulfilled') {
        setCloudHistory(remoteResult.value)
      } else {
        setCloudHistoryError(
          t(
            'settings.settingsSync.history.cloudLoadError',
            'Could not load cloud revision history. Check your connection and try again.'
          )
        )
      }
    } finally {
      if (mountedRef.current && historyReqIdRef.current === reqId) {
        setHistoryLoading(false)
      }
    }
  }

  const openInspect = async (): Promise<void> => {
    setInspectOpen(true)
    if (isFixture || !api) {
      return
    }
    const reqId = inspectReqIdRef.current + 1
    inspectReqIdRef.current = reqId
    setInspectData(null)
    setInspectLoading(true)
    try {
      const data = await api.inspectPayload()
      if (mountedRef.current && inspectReqIdRef.current === reqId) {
        setInspectData(data)
      }
    } catch {
      if (mountedRef.current && inspectReqIdRef.current === reqId) {
        setInspectData(null)
        toast.error(fallbackError)
      }
    } finally {
      if (mountedRef.current && inspectReqIdRef.current === reqId) {
        setInspectLoading(false)
      }
    }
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
    inspectOpen,
    setInspectOpen,
    inspectLoading,
    inspectData,
    openHistory,
    openInspect,
    runRestoreBackup,
    runRestoreCloudRevision,
    runSetIgnoredKeys,
    runSetDeviceLabel
  }
}
