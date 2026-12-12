import type { StateCreator } from 'zustand'
import { createUsageProjection, type UsageProjection } from './usage-provider-projection'
import type { ProviderUsageSlice, UsageProviderConfig } from './usage-provider-slice-contract'
import type { AppState } from '../../types'

import type { UsageSnapshot, UsageProviderTypes } from './usage-provider-types'

import { createUsagePatch, createInitialUsageData } from './usage-provider-slice-state'
import { createUsageProviderHostWrites } from './usage-provider-host-writes'

export function createUsageProviderSlice<
  Prefix extends string,
  Name extends string,
  T extends UsageProviderTypes<string, string, UsageSnapshot>
>(
  config: UsageProviderConfig<Prefix, Name, T>
): StateCreator<AppState, [], [], ProviderUsageSlice<Prefix, Name, T>> {
  return (set, get) => {
    const host = createUsageProviderHostWrites<T>(config.prefix, set, get)
    const { shownView, read, update, updateFailure, stopLoading, markLoading } = host

    type Intent = UsageProjection['intent']
    type Operation = UsageProjection & {
      phase: 'reading' | 'refreshing' | 'projecting'
      disconnected: boolean
      readOnFailure: boolean
      promise: Promise<void>
    }
    let operation: Operation | null = null
    let pending: Intent | null = null
    const ended = (op: Operation): boolean =>
      operation !== op || op.disconnected || op.view !== shownView()
    const clearUsage = (view: number, scanState: T['snapshot']['scanState']) => {
      if (operation?.view === view) {
        operation = null
        pending = null
      }
      update(view, {
        scanState: { ...scanState, isScanning: scanState.enabled },
        summary: null,
        daily: [],
        modelBreakdown: [],
        projectBreakdown: [],
        recentSessions: []
      })
    }
    const queueIntent = (intent: Intent): void => {
      pending = pending === null || intent > pending ? intent : pending
    }
    const request = (intent: Intent, recovery = false): Promise<void> => {
      const { statsHost: target, statsHostEpoch: view } = get()
      if (intent === 2) {
        markLoading(view)
      }
      if (operation && operation.view !== view) {
        operation.disconnected = true
        operation = null
        pending = null
      }
      if (operation) {
        if (recovery) {
          operation.readOnFailure = true
          if (operation.disconnected) {
            queueIntent(0)
          }
        } else if (
          operation.disconnected ||
          intent > operation.intent ||
          (intent > 0 && operation.phase === 'projecting')
        ) {
          queueIntent(intent)
        }
        return operation.promise
      }
      const current: Operation = {
        view,
        intent,
        phase: 'reading',
        disconnected: false,
        readOnFailure: false,
        promise: Promise.resolve()
      }
      operation = current
      const api = config.getApi(target)
      const { project, joinScan } = createUsageProjection<T>(api, config, host, current, {
        ended: () => ended(current),
        forcePending: () => pending === 2,
        clearUsage
      })
      const unsubscribe = api.onConnectionChanged?.((connected, detail) => {
        if (detail?.initial || detail?.unavailable) {
          return
        }
        if (!connected && operation === current) {
          if (current.intent === 2 || pending === 2) {
            updateFailure(view, { refresh: true })
          }
          current.disconnected = true
          current.readOnFailure = false
          pending = null
          stopLoading(view)
        }
      })
      // Publish the operation before the first port handshake can notify mounted readers.
      current.promise = Promise.resolve()
        .then(async () => {
          let next: Intent | null = intent
          while (next !== null && operation === current && view === shownView()) {
            current.intent = next
            current.phase = 'reading'
            current.disconnected = false
            current.readOnFailure = false
            pending = null
            try {
              const state = await api.getScanState(next === 0 ? 'recovery' : undefined)
              if (ended(current)) {
                throw new Error('Usage disconnected.')
              }
              if (state) {
                if (!state.enabled) {
                  clearUsage(view, state)
                  updateFailure(view, { read: false })
                  break
                }
                update(view, {
                  scanState: next === 2 || pending === 2 ? { ...state, isScanning: true } : state
                })
                const baseline = await project(next > 0)
                if (ended(current)) {
                  throw new Error('Usage disconnected.')
                }
                if (next > 0) {
                  current.phase = 'refreshing'
                  const olderFailure = read().failure
                  const refreshed = await api.refresh({ force: next === 2 })
                  if (ended(current)) {
                    throw new Error('Usage disconnected.')
                  }
                  current.phase = 'projecting'
                  let completed = await project(false)
                  // Join the WSL scan without advancing the baseline past its completion.
                  while (
                    config.name === 'Antigravity' &&
                    completed?.enabled &&
                    completed.isScanning &&
                    pending !== 2 &&
                    !ended(current)
                  ) {
                    await joinScan()
                    completed = await project(false)
                  }
                  if (ended(current)) {
                    throw new Error('Usage disconnected.')
                  }
                  if (
                    completed?.enabled &&
                    !completed.isScanning &&
                    !completed.lastScanError &&
                    ((next === 2 &&
                      refreshed &&
                      !refreshed.isScanning &&
                      !refreshed.lastScanError) ||
                      ((next === 1 || refreshed?.isScanning) &&
                        olderFailure === read().failure &&
                        baseline &&
                        completed.lastScanCompletedAt !== null &&
                        (baseline.lastScanCompletedAt === null ||
                          completed.lastScanCompletedAt > baseline.lastScanCompletedAt)))
                  ) {
                    updateFailure(view, { refresh: false })
                  }
                }
                updateFailure(view, { read: false })
              }
            } catch (error) {
              if (operation !== current || view !== shownView()) {
                break
              }
              updateFailure(view, { read: true, ...(next === 2 ? { refresh: true } : {}) })
              if (pending !== 2) {
                stopLoading(view)
              }
              if (current.readOnFailure) {
                queueIntent(0)
              }
              console.error(`Failed to fetch ${config.name} usage:`, error)
            }
            next = view === shownView() ? pending : null
          }
          if (operation === current) {
            operation = null
          }
        })
        .finally(() => {
          unsubscribe?.()
          if (operation === current) {
            operation = null
          }
        })
      return current.promise
    }
    const fetchUsage = (opts?: { forceRefresh?: boolean }): Promise<void> =>
      request(opts?.forceRefresh ? 2 : 1)
    const applySelection = async () => {
      const current = operation
      if (current?.projectSelection && !ended(current)) {
        queueIntent(1)
        await current.projectSelection()
        return
      }
      await fetchUsage()
    }
    const observeUsage = (): (() => void) => {
      const { statsHost: target, statsHostEpoch: view } = get()
      const unsubscribe = config.getApi(target).onConnectionChanged?.((connected, detail) => {
        if (detail?.initial || detail?.unavailable) {
          updateFailure(view, { terminal: detail.unavailable === true })
          return
        }
        if (connected) {
          updateFailure(view, { terminal: false })
          if (view === shownView()) {
            void request(0, true)
          }
        } else {
          stopLoading(view)
        }
      })
      void fetchUsage()
      return () => unsubscribe?.()
    }

    const setEnabled = async (enabled: boolean): Promise<void> => {
      const { statsHost: target, statsHostEpoch: view } = get()
      try {
        const nextScanState: T['snapshot']['scanState'] | undefined = await config
          .getApi(target)
          .setEnabled({ enabled })
        if (!nextScanState) {
          return
        }
        updateFailure(
          view,
          enabled
            ? { setting: false, read: false, terminal: false }
            : { setting: false, read: false, terminal: false, refresh: false }
        )
        clearUsage(
          view,
          enabled
            ? {
                ...nextScanState,
                lastScanCompletedAt: null,
                lastScanError: null
              }
            : nextScanState
        )
        if (enabled && view === shownView()) {
          await fetchUsage({ forceRefresh: true })
        }
      } catch (error) {
        updateFailure(view, { setting: true })
        stopLoading(view)
        console.error(`Failed to update ${config.name} usage setting:`, error)
      }
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The configured prefix/name maps the declared data and action keys for this provider.
    return {
      ...createUsagePatch(
        config.prefix,
        createInitialUsageData<T>(config.initialScope, config.initialRange)
      ),
      [`set${config.name}UsageEnabled`]: setEnabled,
      [`set${config.name}UsageScope`]: async (scope: T['scope']) => {
        update(shownView(), { scope })
        await applySelection()
      },
      [`set${config.name}UsageRange`]: async (range: T['range']) => {
        update(shownView(), { range })
        await applySelection()
      },
      [`fetch${config.name}Usage`]: fetchUsage,
      [`observe${config.name}Usage`]: observeUsage,
      [`enable${config.name}Usage`]: () => setEnabled(true),
      [`refresh${config.name}Usage`]: () => fetchUsage({ forceRefresh: true })
    } as ProviderUsageSlice<Prefix, Name, T>
  }
}
