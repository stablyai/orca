import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  DEFAULT_SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncActionResult,
  type SettingsSyncCategory,
  type SettingsSyncStatus,
  type SettingsSyncStrategy
} from '../../../../../shared/settings-sync/settings-sync-types'

export type SettingsSyncBusyAction =
  | 'enable'
  | 'cancel'
  | 'disable'
  | 'sync'
  | 'undo'
  | 'clear'
  | null

export { useDelayedFlag } from './use-delayed-flag'

export function useSettingsSyncPaneState(initialStatus?: SettingsSyncStatus) {
  const t = useTranslate()
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
  const mountedRef = useMountedRef()
  const isFixture = initialStatus !== undefined
  const api = window.api?.settingsSync

  const [liveStatus, setLiveStatus] = useState<SettingsSyncStatus | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busyAction, setBusyAction] = useState<SettingsSyncBusyAction>(null)
  const [pendingCategory, setPendingCategory] = useState<SettingsSyncCategory | null>(null)
  const [confirmUndoOpen, setConfirmUndoOpen] = useState(false)
  const [undoDialogError, setUndoDialogError] = useState<string | null>(null)
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [clearDialogError, setClearDialogError] = useState<string | null>(null)

  const statusEpochRef = useRef(0)

  const applyAuthoritativeStatus = useCallback((next: SettingsSyncStatus) => {
    statusEpochRef.current += 1
    setLiveStatus(next)
    setLoadFailed(false)
  }, [])

  useOrcaProfileAuthStatusRefresh()

  const loadInitialStatus = useCallback(() => {
    if (isFixture || !api) {
      return
    }
    const requestEpoch = statusEpochRef.current
    setLoadFailed(false)
    void api
      .getStatus()
      .then((next) => {
        if (mountedRef.current && statusEpochRef.current === requestEpoch) {
          applyAuthoritativeStatus(next)
        }
      })
      .catch(() => {
        if (mountedRef.current && statusEpochRef.current === requestEpoch) {
          setLoadFailed(true)
        }
      })
  }, [api, applyAuthoritativeStatus, isFixture, mountedRef])

  useEffect(() => {
    if (isFixture) {
      return
    }
    const syncApi = window.api?.settingsSync
    if (!syncApi) {
      return
    }
    let active = true
    const requestEpoch = statusEpochRef.current
    const unsubscribe = syncApi.onStatusChanged((next) => {
      if (active) {
        applyAuthoritativeStatus(next)
      }
    })
    void syncApi
      .getStatus()
      .then((next) => {
        if (active && statusEpochRef.current === requestEpoch) {
          applyAuthoritativeStatus(next)
        }
      })
      .catch(() => {
        if (active && statusEpochRef.current === requestEpoch) {
          setLoadFailed(true)
        }
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [applyAuthoritativeStatus, isFixture])

  const status = initialStatus ?? liveStatus
  const statusReady = status !== null
  const isLoadingStatus = !isFixture && Boolean(api) && !statusReady && !loadFailed
  const connected = statusReady ? status.accountConnected : false
  const canConnect = statusReady ? status.accountConfigured : authStatus?.configured === true
  const enabled = statusReady && status.enabled
  const isBusy = status?.state === 'syncing' || busyAction !== null || pendingCategory !== null
  const categories = status?.categories ?? DEFAULT_SETTINGS_SYNC_CATEGORIES
  const allCategoriesOff = SETTINGS_SYNC_CATEGORIES.every((category) => !categories[category])

  const fallbackError = t(
    'settings.settingsSync.actionFailed',
    'Settings Sync could not complete that action. Try again.'
  )

  const runToastAction = async (
    action: Exclude<SettingsSyncBusyAction, null>,
    invoke: () => Promise<SettingsSyncActionResult>,
    successMessage?: string
  ): Promise<void> => {
    if (!api || busyAction !== null) {
      return
    }
    setBusyAction(action)
    try {
      const result = await invoke()
      if (!mountedRef.current) {
        return
      }
      applyAuthoritativeStatus(result.status)
      if (!result.ok) {
        toast.error(result.error ?? fallbackError)
      } else if (successMessage) {
        toast.success(successMessage)
      }
    } catch {
      if (mountedRef.current) {
        toast.error(fallbackError)
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  const runDialogAction = async (
    action: 'undo' | 'clear',
    invoke: () => Promise<SettingsSyncActionResult>,
    setOpen: (open: boolean) => void,
    setError: (error: string | null) => void,
    successMessage: string
  ): Promise<void> => {
    if (!api || busyAction !== null) {
      return
    }
    setBusyAction(action)
    setError(null)
    try {
      const result = await invoke()
      if (!mountedRef.current) {
        return
      }
      applyAuthoritativeStatus(result.status)
      if (!result.ok) {
        setError(result.error ?? fallbackError)
      } else {
        setOpen(false)
        toast.success(successMessage)
      }
    } catch {
      if (mountedRef.current) {
        setError(fallbackError)
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  const runEnable = async (strategy?: SettingsSyncStrategy): Promise<string | null> => {
    if (!api || busyAction !== null) {
      return null
    }
    setBusyAction('enable')
    try {
      const result = await api.enable(strategy ? { strategy } : undefined)
      if (!mountedRef.current) {
        return null
      }
      applyAuthoritativeStatus(result.status)
      if (!result.ok) {
        const message = result.error ?? fallbackError
        if (!strategy || !result.status.pendingFirstSyncChoice) {
          toast.error(message)
        }
        return message
      }
      if (!result.needsFirstSyncChoice) {
        toast.success(t('settings.settingsSync.toast.enabled', 'Settings Sync enabled'))
      }
      return null
    } catch {
      if (mountedRef.current && (!strategy || !status?.pendingFirstSyncChoice)) {
        toast.error(fallbackError)
      }
      return fallbackError
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  const runDisable = () =>
    runToastAction(
      'disable',
      () => api!.disable(),
      t('settings.settingsSync.toast.disabled', 'Settings Sync turned off on this computer')
    )

  const runSyncNow = () =>
    runToastAction(
      'sync',
      () => api!.syncNow(),
      t('settings.settingsSync.toast.synced', 'Settings synced')
    )

  const handleCancelFirstSync = () => runToastAction('cancel', () => api!.cancelFirstSync())

  const runUndo = () =>
    runDialogAction(
      'undo',
      () => api!.undoLastSync(),
      setConfirmUndoOpen,
      setUndoDialogError,
      t(
        'settings.settingsSync.toast.undone',
        'Previous settings restored and sync paused on this computer'
      )
    )

  const runClearCloud = () =>
    runDialogAction(
      'clear',
      () => api!.clearCloud(),
      setConfirmClearOpen,
      setClearDialogError,
      t('settings.settingsSync.toast.cleared', 'Cloud settings deleted; local settings kept')
    )

  const toggleCategory = async (category: SettingsSyncCategory): Promise<void> => {
    if (!api || !statusReady || pendingCategory !== null || busyAction !== null) {
      return
    }
    setPendingCategory(category)
    try {
      const result = await api.setCategories({ [category]: !categories[category] })
      if (!mountedRef.current) {
        return
      }
      applyAuthoritativeStatus(result.status)
      if (!result.ok) {
        toast.error(result.error ?? fallbackError)
      }
    } catch {
      if (mountedRef.current) {
        toast.error(fallbackError)
      }
    } finally {
      if (mountedRef.current) {
        setPendingCategory(null)
      }
    }
  }

  return {
    api,
    isFixture,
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
    pendingCategory,
    categories,
    allCategoriesOff,
    confirmUndoOpen,
    setConfirmUndoOpen,
    undoDialogError,
    setUndoDialogError,
    confirmClearOpen,
    setConfirmClearOpen,
    clearDialogError,
    setClearDialogError,
    loadInitialStatus,
    runEnable,
    runDisable,
    runSyncNow,
    toggleCategory,
    runUndo,
    runClearCloud,
    handleCancelFirstSync
  }
}
