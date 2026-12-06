// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { setImmediate } from 'node:timers/promises'
import {
  observeUsageHistoryScans,
  type UsageHistoryScanObservation
} from './usage-history-scan-observation'
import type { UsageHistorySource } from './usage-history-source-state'

const disposers: (() => void)[] = []
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose())
})
const source = (): UsageHistorySource => ({
  provider: 'codex',
  status: 'ready',
  enabled: true,
  isScanning: false,
  lastScanCompletedAt: 1,
  error: null,
  rows: []
})

it('observes host start and completion while the long command remains unresolved and keeps the cached source', async () => {
  let current = source()
  let state = {
    enabled: true,
    isScanning: true,
    lastScanStartedAt: 2,
    lastScanCompletedAt: 1,
    lastScanError: null
  }
  const firstState = Promise.withResolvers<typeof state>()
  const observed = Promise.withResolvers<void>()
  const completed = Promise.withResolvers<void>()
  let first = true
  const observation: UsageHistoryScanObservation = {
    isCurrent: () => true,
    providers: new Map([
      [
        'codex',
        {
          api: {
            getScanState: () => {
              if (first) {
                first = false
                return firstState.promise
              }
              return Promise.resolve(state)
            }
          },
          update: (patch) => {
            current = { ...current, ...patch }
            observed.resolve()
          },
          read: async () => {
            current = { ...current, historyToday: '2026-12-06' }
            completed.resolve()
          }
        }
      ]
    ])
  }
  const poller = observeUsageHistoryScans({
    current: () => observation,
    sources: () => [current],
    hasCommand: () => true,
    refreshStale: () => {
      throw new Error('An admitted refresh must not be replaced')
    }
  })
  disposers.push(poller)
  const cached = current.rows
  firstState.resolve(state)
  await observed.promise
  expect(current.isScanning).toBe(true)
  expect(current.rows).toBe(cached)
  expect(current.lastScanCompletedAt).toBe(1)
  await setImmediate()
  state = { ...state, isScanning: false, lastScanCompletedAt: 3 }
  poller.refresh()
  await completed.promise
  expect(current.isScanning).toBe(false)
  expect(current.lastScanCompletedAt).toBe(3)
  expect(current.historyToday).toBe('2026-12-06')
})

it('refuses a state reply and completion projection from an owner generation that was replaced', async () => {
  let current = source()
  const pending = Promise.withResolvers<{
    enabled: boolean
    isScanning: boolean
    lastScanStartedAt: number
    lastScanCompletedAt: number
    lastScanError: null
  }>()
  let owns = true
  const observation: UsageHistoryScanObservation = {
    isCurrent: () => owns,
    providers: new Map([
      [
        'codex',
        {
          api: { getScanState: () => pending.promise },
          update: (patch) => {
            current = { ...current, ...patch }
          },
          read: async () => {
            throw new Error('An old owner must never replace the new owner history')
          }
        }
      ]
    ])
  }
  const poller = observeUsageHistoryScans({
    current: () => observation,
    sources: () => [current],
    hasCommand: () => false,
    refreshStale: () => {}
  })
  disposers.push(poller)
  owns = false
  pending.resolve({
    enabled: true,
    isScanning: false,
    lastScanStartedAt: 10,
    lastScanCompletedAt: 11,
    lastScanError: null
  })
  await pending.promise
  await setImmediate()
  expect(current.lastScanCompletedAt).toBe(1)
  expect(current.historyToday).toBeUndefined()
})
