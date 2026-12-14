import { useState } from 'react'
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
  type SettingsSyncConflictChoice,
  type SettingsSyncStatus,
  type SettingsSyncStrategy
} from '../../../../../shared/settings-sync/settings-sync-types'
import { useSettingsSyncLiveStatus } from './use-settings-sync-ambient-status'
import { useSettingsSyncHistoryState } from './use-settings-sync-history-state'
import {
  executeCategoryToggle,
  executeSyncAction,
  type SettingsSyncBusyAction
} from './settings-sync-pane-actions'

export type { SettingsSyncBusyAction } from './settings-sync-pane-actions'
export { useDelayedFlag } from './use-delayed-flag'

export function useSettingsSyncPaneState(initialStatus?: SettingsSyncStatus) {
  const t = useTranslate()
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
  const mountedRef = useMountedRef()
  const isFixture = initialStatus !== undefined
  const api = window.api?.settingsSync

  const { liveStatus, loadFailed, applyAuthoritativeStatus, loadInitialStatus } =
    useSettingsSyncLiveStatus(isFixture)
  const [busyAction, setBusyAction] = useState<SettingsSyncBusyAction>(null)
  const [pendingCategory, setPendingCategory] = useState<SettingsSyncCategory | null>(null)
  const [confirmUndoOpen, setConfirmUndoOpen] = useState(false)
  const [undoDialogError, setUndoDialogError] = useState<string | null>(null)
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [clearDialogError, setClearDialogError] = useState<string | null>(null)
  const [conflictsOpenFor, setConflictsOpenFor] = useState<string | null>(null)

  useOrcaProfileAuthStatusRefresh()

  const status = initialStatus ?? liveStatus
  const statusReady = status !== null
  const conflictToken = status?.pendingConflicts
    ? `${status.pendingConflicts.remoteSyncGeneration}:${status.pendingConflicts.remoteRevision}:${status.pendingConflicts.detectedAt}`
    : null
  const conflictsOpen = conflictToken !== null && conflictsOpenFor === conflictToken
  const setConflictsOpen = (open: boolean): void => {
    setConflictsOpenFor(open ? conflictToken : null)
  }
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

  const runAction = (
    action: Exclude<SettingsSyncBusyAction, null>,
    invoke: () => Promise<SettingsSyncActionResult>
  ): Promise<{ result: SettingsSyncActionResult | null; thrown: boolean }> =>
    executeSyncAction({
      action,
      invoke,
      mountedRef,
      setBusyAction,
      applyAuthoritativeStatus
    })

  const runToastAction = async (
    action: Exclude<SettingsSyncBusyAction, null>,
    invoke: () => Promise<SettingsSyncActionResult>,
    successMessage?: string
  ): Promise<boolean> => {
    if (!api || busyAction !== null) {
      return false
    }
    const { result, thrown } = await runAction(action, invoke)
    if (thrown) {
      toast.error(fallbackError)
      return false
    }
    if (!result) {
      return false
    }
    if (!result.ok) {
      toast.error(result.error ?? fallbackError)
      return false
    }
    if (successMessage) {
      toast.success(successMessage)
    }
    return true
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
    setError(null)
    const { result, thrown } = await runAction(action, invoke)
    if (thrown) {
      setError(fallbackError)
      return
    }
    if (!result) {
      return
    }
    if (!result.ok) {
      setError(result.error ?? fallbackError)
    } else {
      setOpen(false)
      toast.success(successMessage)
    }
  }

  const runEnable = async (
    strategy?: SettingsSyncStrategy,
    resolutions?: Record<string, SettingsSyncConflictChoice>
  ): Promise<string | null> => {
    if (!api || busyAction !== null) {
      return null
    }
    const pendingChoice = status?.pendingFirstSyncChoice
    const reviewed =
      (strategy || resolutions) && pendingChoice
        ? {
            remoteSyncGeneration: pendingChoice.remoteSyncGeneration,
            remoteRevision: pendingChoice.remoteRevision,
            localFingerprint: pendingChoice.localFingerprint
          }
        : undefined
    const { result, thrown } = await runAction('enable', () =>
      api.enable(strategy || resolutions ? { strategy, resolutions, reviewed } : undefined)
    )
    if (thrown) {
      if (!strategy || !status?.pendingFirstSyncChoice) {
        toast.error(fallbackError)
      }
      return fallbackError
    }
    if (!result) {
      return null
    }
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
  }

  const runResolveConflicts = async (
    resolutions: Record<string, SettingsSyncConflictChoice>
  ): Promise<boolean> => {
    const ok = await runToastAction(
      'resolve',
      () => api!.resolveConflicts(resolutions),
      t('settings.settingsSync.toast.conflictsResolved', 'Conflicts resolved and synced')
    )
    if (ok && mountedRef.current) {
      setConflictsOpenFor(null)
    }
    return ok
  }

  const runSyncNow = async (): Promise<boolean> => {
    if (!api || busyAction !== null) {
      return false
    }
    const { result, thrown } = await runAction('sync', () => api.syncNow())
    if (thrown) {
      toast.error(fallbackError)
      return false
    }
    if (!result) {
      return false
    }
    if (!result.ok) {
      toast.error(result.error ?? fallbackError)
      return false
    }
    if (result.hasConflicts) {
      toast.warning(
        t(
          'settings.settingsSync.toast.conflictsFound',
          'Sync paused — review conflicting settings to continue.'
        )
      )
      return true
    }
    if (result.status.state === 'synced') {
      toast.success(t('settings.settingsSync.toast.synced', 'Settings synced'))
    }
    return true
  }

  const toggleCategory = async (category: SettingsSyncCategory): Promise<void> => {
    if (!api || !statusReady || pendingCategory !== null || busyAction !== null) {
      return
    }
    await executeCategoryToggle({
      category,
      nextValue: !categories[category],
      invoke: (patch) => api.setCategories(patch),
      mountedRef,
      setPendingCategory,
      applyAuthoritativeStatus,
      fallbackError
    })
  }

  const historyState = useSettingsSyncHistoryState({
    api,
    isFixture,
    mountedRef,
    fallbackError,
    applyAuthoritativeStatus,
    runToastAction
  })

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
    conflictsOpen,
    setConflictsOpen,
    ...historyState,
    loadInitialStatus,
    runEnable,
    runDisable: () =>
      runToastAction(
        'disable',
        () => api!.disable(),
        t('settings.settingsSync.toast.disabled', 'Settings Sync turned off on this computer')
      ),
    runSyncNow,
    runResolveConflicts,
    toggleCategory,
    runUndo: () =>
      runDialogAction(
        'undo',
        () => api!.undoLastSync(),
        setConfirmUndoOpen,
        setUndoDialogError,
        t(
          'settings.settingsSync.toast.undone',
          'Previous settings restored and sync paused on this computer'
        )
      ),
    runClearCloud: () =>
      runDialogAction(
        'clear',
        () => api!.clearCloud(),
        setConfirmClearOpen,
        setClearDialogError,
        t('settings.settingsSync.toast.cleared', 'Cloud settings deleted; local settings kept')
      ),
    handleCancelFirstSync: () => runToastAction('cancel', () => api!.cancelFirstSync())
  }
}
