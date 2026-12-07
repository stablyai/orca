import type { BackendConnectionPurpose } from '../../../../shared/backend/backend-service-contract'
import { mergeUsageFailure } from '../../store/slices/usage/usage-provider-slice-state'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UsageHistoryProvider } from '../../../../shared/usage-history-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  resolveUsageHistoryTarget,
  supportsUsageHistory,
  usageHistoryApi,
  usageHistoryAccounts
} from './usage-history-client'
import {
  observeUsageHistoryScans,
  type UsageHistoryScanObservation
} from './usage-history-scan-observation'

import {
  createInitialUsageHistorySources as initialSources,
  USAGE_HISTORY_PROVIDERS as PROVIDERS,
  type UsageHistorySource
} from './usage-history-source-state'
export type { UsageHistorySource } from './usage-history-source-state'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

type OwnedUsageHistory = {
  ownerKey: string
  sources: UsageHistorySource[]
  accounts: ProviderAccountsSnapshot | null
}

export function useUsageHistory(target: RuntimeClientTarget = LOCAL_TARGET) {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const ownerKey = environmentId === null ? 'local' : `environment:${environmentId}`
  const [owned, setOwned] = useState<OwnedUsageHistory>(() => ({
    ownerKey,
    sources: initialSources(),
    accounts: null
  }))
  const [isRefreshing, setRefreshing] = useState(false)
  const latest = useRef(owned)
  latest.current = owned
  const observation = useRef<UsageHistoryScanObservation | null>(null)
  const scanPoller = useRef<ReturnType<typeof observeUsageHistoryScans> | null>(null)
  const generation = useRef(0)
  const pendingCommands = useRef<Map<UsageHistoryProvider, 'refresh' | 'setting'> | null>(null)

  const load = useCallback(
    async (
      mode: 'read' | 'stale' | 'force' = 'read',
      enable?: UsageHistoryProvider,
      purpose?: BackendConnectionPurpose
    ) => {
      const request = ++generation.current
      observation.current = null
      const commands = new Map<UsageHistoryProvider, 'refresh' | 'setting'>()
      pendingCommands.current = commands
      scanPoller.current?.replan()
      let owner: RuntimeClientTarget =
        environmentId === null ? LOCAL_TARGET : { kind: 'environment', environmentId }
      setRefreshing(true)
      setOwned((current) =>
        current.ownerKey === ownerKey
          ? current
          : { ownerKey, sources: initialSources(), accounts: null }
      )
      const isCurrent = () => generation.current === request
      const finish = (): void => {
        if (isCurrent()) {
          pendingCommands.current = null
          setRefreshing(false)
        }
      }
      const update = (
        provider: UsageHistoryProvider,
        patch:
          | Partial<UsageHistorySource>
          | ((source: UsageHistorySource) => Partial<UsageHistorySource>)
      ): void => {
        if (isCurrent()) {
          setOwned((current) =>
            current.ownerKey === ownerKey
              ? {
                  ...current,
                  sources: current.sources.map((source) =>
                    source.provider === provider
                      ? { ...source, ...(typeof patch === 'function' ? patch(source) : patch) }
                      : source
                  )
                }
              : current
          )
        }
      }
      try {
        owner = await resolveUsageHistoryTarget(owner)
        if (!isCurrent()) {
          return
        }
        const supported = await supportsUsageHistory(owner)
        if (!isCurrent()) {
          return
        }
        if (!supported) {
          PROVIDERS.forEach((provider) =>
            update(provider, {
              status: 'unsupported',
              enabled: false,
              rows: [],
              error: null,
              isScanning: false,
              lastScanCompletedAt: null,
              needsRescan: false
            })
          )
          finish()
          return
        }
        void usageHistoryAccounts(owner)
          .then((accounts) => {
            if (isCurrent()) {
              setOwned((current) =>
                current.ownerKey === ownerKey ? { ...current, accounts } : current
              )
            }
          })
          .catch(() => {})
      } catch (error) {
        PROVIDERS.forEach((provider) =>
          update(provider, {
            status: 'error',
            isScanning: false,
            error: error instanceof Error ? error.message : String(error)
          })
        )
        finish()
        return
      }
      const observed: UsageHistoryScanObservation = { isCurrent, providers: new Map() }
      observation.current = observed
      await Promise.all(
        PROVIDERS.map(async (provider) => {
          const settled = (action: 'refresh' | 'setting'): void => {
            commands.delete(provider)
            update(provider, (source) => ({
              failure: mergeUsageFailure(source.failure ?? null, { [action]: false })
            }))
          }
          try {
            const api = usageHistoryApi(owner, provider)
            if (provider === enable) {
              commands.set(provider, 'setting')
              await api.setEnabled({ enabled: true })
              settled('setting')
              if (!isCurrent()) {
                return
              }
            }
            const read = async () => {
              const snapshot = await api.getSnapshot(
                { scope: 'all', range: 'all', limit: 0, includeHistory: true },
                purpose
              )
              if (!isCurrent()) {
                return
              }
              if (!snapshot) {
                update(provider, { status: 'unsupported', rows: [], isScanning: false })
                return
              }
              update(provider, (source) => ({
                status: snapshot.history === undefined ? 'unsupported' : 'ready',
                failure: mergeUsageFailure(source.failure ?? null, {
                  terminal: false,
                  read: false
                }),
                historyToday: snapshot.historyToday,
                enabled: snapshot.scanState.enabled,
                isScanning: snapshot.scanState.isScanning,
                lastScanStartedAt: snapshot.scanState.lastScanStartedAt,
                lastScanCompletedAt: snapshot.scanState.lastScanCompletedAt,
                error: snapshot.scanState.lastScanError,
                needsRescan: snapshot.historyNeedsRescan === true,
                rows:
                  snapshot.scanState.enabled && !snapshot.historyNeedsRescan
                    ? (snapshot.history ?? [])
                    : []
              }))
              return snapshot
            }
            observed.providers.set(provider, {
              api,
              read,
              update: (patch) => update(provider, patch)
            })
            if (mode === 'stale') {
              const cached = await read()
              if (!isCurrent() || !cached?.scanState.enabled || cached.history === undefined) {
                return
              }
            }
            if (mode !== 'read') {
              commands.set(provider, 'refresh')
              await api.refresh({ force: mode === 'force' })
              settled('refresh')
              if (!isCurrent()) {
                return
              }
            }
            await read()
          } catch (error) {
            const pending = commands.get(provider)
            commands.delete(provider)
            update(provider, (source) => ({
              status: 'error',
              isScanning: false,
              error: error instanceof Error ? error.message : String(error),
              failure: mergeUsageFailure(source.failure ?? null, {
                read: true,
                ...(pending === 'refresh' ? { refresh: true } : {}),
                ...(pending === 'setting' ? { setting: true } : {})
              })
            }))
          }
        })
      )
      finish()
    },
    [environmentId, ownerKey]
  )

  const invalidate = useCallback(() => {
    generation.current++
    pendingCommands.current = null
    observation.current = null
  }, [])
  useEffect(() => {
    let active = true
    const api = environmentId === null ? usageHistoryApi(LOCAL_TARGET, 'claude') : null
    const unsubscribe = api?.onConnectionChanged?.((connected, detail) => {
      if (!active) {
        return
      }
      if (connected) {
        if (!detail?.initial && pendingCommands.current === null) {
          void load('read', undefined, 'recovery')
        }
        return
      }
      const pending = new Map(pendingCommands.current ?? [])
      invalidate()
      setRefreshing(false)
      setOwned((current) =>
        current.ownerKey === ownerKey
          ? {
              ...current,
              sources: current.sources.map((source) => ({
                ...source,
                status: 'error',
                isScanning: false,
                failure: mergeUsageFailure(source.failure ?? null, {
                  terminal: detail?.unavailable === true,
                  read: true,
                  ...(pending?.get(source.provider) === 'refresh' ? { refresh: true } : {}),
                  ...(pending?.get(source.provider) === 'setting' ? { setting: true } : {})
                })
              }))
            }
          : current
      )
    })
    void load('stale', undefined, 'recovery')
    const stopObserving = observeUsageHistoryScans({
      current: () => observation.current,
      sources: () => (latest.current.ownerKey === ownerKey ? latest.current.sources : []),
      hasCommand: () => pendingCommands.current !== null,
      refreshStale: () => {
        void load('stale', undefined, 'recovery')
      }
    })
    scanPoller.current = stopObserving
    return () => {
      active = false
      unsubscribe?.()
      stopObserving()
      scanPoller.current = null
      invalidate()
    }
  }, [environmentId, ownerKey, load, invalidate])

  return {
    sources: owned.ownerKey === ownerKey ? owned.sources : initialSources(),
    accounts: owned.ownerKey === ownerKey ? owned.accounts : null,
    isRefreshing:
      owned.ownerKey !== ownerKey ||
      isRefreshing ||
      owned.sources.some((source) => source.isScanning),
    refresh: () => load('force'),
    enable: (provider: UsageHistoryProvider) => load('force', provider)
  }
}
