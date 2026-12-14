import { useCallback, useEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import type { useTranslate } from '@/i18n/use-translate'
import type { SettingsSyncStatus } from '../../../../../shared/settings-sync/settings-sync-types'

type Translate = ReturnType<typeof useTranslate>

export type SettingsSyncAttentionLevel = 'none' | 'warning' | 'error'

export function getSettingsSyncAttentionLevel(
  status: SettingsSyncStatus | null
): SettingsSyncAttentionLevel {
  if (!status || !status.accountConnected) {
    return 'none'
  }
  if (status.state === 'error') {
    return 'error'
  }
  if (status.state === 'has-conflicts' || status.state === 'cleared-remotely') {
    return 'warning'
  }
  return 'none'
}

export function getSettingsSyncAmbientDisplay(
  status: SettingsSyncStatus | null,
  t: Translate
): {
  label: string
  badgeVariant: 'success' | 'warning' | 'destructive' | 'secondary' | 'compactMuted'
  textClass: string
} | null {
  if (!status || !status.accountConnected) {
    return null
  }
  switch (status.state) {
    case 'has-conflicts':
      return {
        label: t('settings.settingsSync.badge.conflicts', 'Conflicts'),
        badgeVariant: 'warning',
        textClass: 'text-status-warning-text'
      }
    case 'error':
      return {
        label: t('settings.settingsSync.badge.error', 'Sync error'),
        badgeVariant: 'destructive',
        textClass: 'text-destructive'
      }
    case 'cleared-remotely':
      return {
        label: t('settings.settingsSync.badge.clearedRemotely', 'Turned off remotely'),
        badgeVariant: 'warning',
        textClass: 'text-status-warning-text'
      }
    case 'policy-disabled':
      return {
        label: t('settings.settingsSync.badge.policyDisabled', 'Managed by team'),
        badgeVariant: 'compactMuted',
        textClass: 'text-muted-foreground'
      }
    case 'offline':
      return {
        label: t('settings.settingsSync.badge.offline', 'Offline'),
        badgeVariant: 'compactMuted',
        textClass: 'text-muted-foreground'
      }
    case 'syncing':
      return {
        label: t('settings.settingsSync.badge.syncing', 'Syncing…'),
        badgeVariant: 'secondary',
        textClass: 'text-muted-foreground'
      }
    case 'paused':
      return {
        label: t('settings.settingsSync.badge.paused', 'Paused'),
        badgeVariant: 'compactMuted',
        textClass: 'text-muted-foreground'
      }
    case 'synced':
      return {
        label: t('settings.settingsSync.badge.synced', 'Synced'),
        badgeVariant: 'success',
        textClass: 'text-muted-foreground'
      }
    case 'account-required':
    case 'disabled':
    case 'idle':
      if (status.cloudSnapshotAvailable && !status.enabled) {
        return {
          label: t('settings.settingsSync.badge.cloudFound', 'Cloud copy found'),
          badgeVariant: 'secondary',
          textClass: 'text-muted-foreground'
        }
      }
      return {
        label: t('settings.settingsSync.badge.off', 'Off'),
        badgeVariant: 'compactMuted',
        textClass: 'text-muted-foreground'
      }
  }
}

export function useSettingsSyncLiveStatus(isFixture: boolean) {
  const mountedRef = useMountedRef()
  const [liveStatus, setLiveStatus] = useState<SettingsSyncStatus | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const statusEpochRef = useRef(0)

  const applyAuthoritativeStatus = useCallback((next: SettingsSyncStatus) => {
    statusEpochRef.current += 1
    setLiveStatus(next)
    setLoadFailed(false)
  }, [])

  const fetchStatusSnapshot = useCallback(
    (isActive?: () => boolean) => {
      const syncApi = window.api?.settingsSync
      if (isFixture || !syncApi) {
        return
      }
      const requestEpoch = statusEpochRef.current
      setLoadFailed(false)
      void syncApi
        .getStatus()
        .then((next) => {
          if (
            (isActive ? isActive() : mountedRef.current) &&
            statusEpochRef.current === requestEpoch
          ) {
            applyAuthoritativeStatus(next)
          }
        })
        .catch(() => {
          if (
            (isActive ? isActive() : mountedRef.current) &&
            statusEpochRef.current === requestEpoch
          ) {
            setLoadFailed(true)
          }
        })
    },
    [applyAuthoritativeStatus, isFixture, mountedRef]
  )

  const loadInitialStatus = useCallback(() => {
    fetchStatusSnapshot()
  }, [fetchStatusSnapshot])

  useEffect(() => {
    const syncApi = !isFixture ? window.api?.settingsSync : undefined
    if (!syncApi) {
      return
    }
    let active = true
    const unsubscribe = syncApi.onStatusChanged((next) => {
      if (active) {
        applyAuthoritativeStatus(next)
      }
    })
    fetchStatusSnapshot(() => active)
    return () => {
      active = false
      unsubscribe()
    }
  }, [applyAuthoritativeStatus, fetchStatusSnapshot, isFixture])

  return {
    liveStatus,
    loadFailed,
    applyAuthoritativeStatus,
    loadInitialStatus
  }
}

// Lightweight subscription for always-mounted chrome (App Rail): only re-renders when attention tier changes.
export function useSettingsSyncAttention(signedIn: boolean): SettingsSyncAttentionLevel {
  const [attention, setAttention] = useState<SettingsSyncAttentionLevel>('none')

  useEffect(() => {
    const api = window.api?.settingsSync
    if (!signedIn || !api) {
      return
    }
    let active = true
    let receivedEvent = false
    const unsubscribe = api.onStatusChanged((next) => {
      if (active) {
        receivedEvent = true
        setAttention(getSettingsSyncAttentionLevel(next))
      }
    })
    void api
      .getStatus()
      .then((next) => {
        if (active && !receivedEvent) {
          setAttention(getSettingsSyncAttentionLevel(next))
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
      unsubscribe()
    }
  }, [signedIn])

  return signedIn ? attention : 'none'
}

export function useSettingsSyncAmbientStatus(signedIn: boolean): SettingsSyncStatus | null {
  const [status, setStatus] = useState<SettingsSyncStatus | null>(null)

  useEffect(() => {
    const api = window.api?.settingsSync
    if (!signedIn || !api) {
      return
    }
    let active = true
    let receivedEvent = false
    const unsubscribe = api.onStatusChanged((next) => {
      if (active) {
        receivedEvent = true
        setStatus(next)
      }
    })
    void api
      .getStatus()
      .then((next) => {
        if (active && !receivedEvent) {
          setStatus(next)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
      unsubscribe()
    }
  }, [signedIn])

  return signedIn ? status : null
}
