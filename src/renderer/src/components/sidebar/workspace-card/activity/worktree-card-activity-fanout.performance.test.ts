// Guards STA-5706: per-worktree sidebar routing and persistent LRU status memoization.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  markFullResync,
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import {
  selectIsSleepingWorktree,
  subscribeWorktreeSleepFor
} from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { NO_UNIFIED_THREADS, useUnifiedThreads } from '../../threads/unified/unified-threads-store'
import { selectWorktreeActivityStatus } from './use-worktree-activity-status'
import { subscribeWorktreeActivityFor } from './worktree-activity-router'

const T0 = 1_700_000_000_000
const WORKTREES = Array.from({ length: 30 }, (_, i) => `wt-${i}`)
const cleanups: (() => void)[] = []

function stopAll(): void {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
}

function setupFleet(
  subscribe: typeof subscribeWorktreeActivityFor,
  withPtys = true,
  onW0Title?: () => void
): number[] {
  const tabsByWorktree: AppState['tabsByWorktree'] = {}
  const ptyIdsByTabId: AppState['ptyIdsByTabId'] = {}
  for (const id of WORKTREES) {
    const tab = makeTab({ id: `tab-${id}`, worktreeId: id, createdAt: T0 })
    if (onW0Title && id === 'wt-0') {
      const { title } = tab
      Object.defineProperty(tab, 'title', {
        enumerable: true,
        get: () => {
          onW0Title()
          return title
        }
      })
    }
    tabsByWorktree[id] = [tab]
    if (withPtys) {
      ptyIdsByTabId[tab.id] = [`pty-${id}`]
    }
  }
  useAppStore.setState({ tabsByWorktree, ptyIdsByTabId, runtimePaneTitlesByTabId: {} })
  const counts = WORKTREES.map(() => 0)
  WORKTREES.forEach((id, i) => {
    const stop = subscribe(id, () => {
      counts[i] += 1
    })
    cleanups.push(stop)
  })
  return counts
}

function report(paneKey: string, worktreeId: string, prompt: string, updatedAt = T0): void {
  const tabId = paneKey.startsWith('tab-') ? paneKey.split(':')[0] : undefined
  const store = useAppStore.getState()
  store.setAgentStatus(
    paneKey,
    { state: 'working', prompt, agentType: 'claude' },
    undefined,
    { updatedAt },
    tabId ? { tabId, worktreeId } : { worktreeId }
  )
}

function setTitle(tabId: string, title: string): void {
  useAppStore.setState((s) => ({
    runtimePaneTitlesByTabId: replaceRecordEntries(s.runtimePaneTitlesByTabId, [
      [tabId, { 1: title }]
    ])
  }))
}

function expectOnly(counts: readonly number[], target: number, expected: number): void {
  expect(counts).toEqual(WORKTREES.map((_, i) => (i === target ? expected : 0)))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  stopAll()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useUnifiedThreads.setState(NO_UNIFIED_THREADS, true)
})

afterEach(() => {
  stopAll()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useUnifiedThreads.setState(NO_UNIFIED_THREADS, true)
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('routes addressed activity to 1 card and keeps LRU memos across alternating workspaces', () => {
  let w0TitleReads = 0
  const counts = setupFleet(subscribeWorktreeActivityFor, true, () => {
    w0TitleReads += 1
  })
  expect(selectWorktreeActivityStatus(useAppStore.getState(), 'wt-0')).toBe('active')
  expect(w0TitleReads).toBeGreaterThan(0)
  w0TitleReads = 0

  report('tab-wt-1:1', 'wt-1', 'tick-1')
  expectOnly(counts, 1, 1)
  expect(selectWorktreeActivityStatus(useAppStore.getState(), 'wt-1')).toBe('working')

  setTitle('tab-wt-1', 'build')
  expectOnly(counts, 1, 2)
  expect(selectWorktreeActivityStatus(useAppStore.getState(), 'wt-1')).toBe('working')

  expect(selectWorktreeActivityStatus(useAppStore.getState(), 'wt-0')).toBe('active')
  expect(w0TitleReads).toBe(0)
})

it('fails open on fleet-wide writes and resets baselines on 0-listener teardown', () => {
  const counts = setupFleet(subscribeWorktreeActivityFor)
  const allOnce = WORKTREES.map(() => 1)

  useAppStore.setState((s) => ({
    runtimePaneTitlesByTabId: markFullResync({ ...s.runtimePaneTitlesByTabId }, 'hydration')
  }))
  expect(counts).toEqual(allOnce)

  counts.fill(0)
  const wsl = { environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state: 'distro-stopped' as const }
  useAppStore.setState({ wslHostStatuses: { 'wsl:ubuntu': { ...wsl, detail: null } } })
  expect(counts).toEqual(allOnce)

  counts.fill(0)
  useUnifiedThreads.setState({ archivedPanes: new Map([['wt-0', new Set(['tab-wt-0:1'])]]) })
  expect(counts).toEqual(allOnce)

  counts.fill(0)
  useAppStore.setState((s) => ({
    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [['wt-0', []]]),
    ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [['tab-wt-0', null]])
  }))
  expect(counts).toEqual(allOnce)

  stopAll()
  useUnifiedThreads.setState({ archivedPanes: new Map() })
  report('tab-wt-5:1', 'wt-5', 'while-unmounted')

  const remount = [0, 0]
  cleanups.push(
    subscribeWorktreeActivityFor('wt-1', () => {
      remount[0] += 1
    }),
    subscribeWorktreeActivityFor('wt-2', () => {
      remount[1] += 1
    })
  )
  setTitle('tab-wt-2', 'tests')
  expect(remount).toEqual([0, 1])
})

it('routes sleep changes by live-agent symmetric diff with 0 steady-state wakeups', () => {
  useAppStore.setState({ agentStatusEpoch: 10 })
  const counts = setupFleet(subscribeWorktreeSleepFor, false)

  report('tab-wt-0:1', 'wt-0', 'start')
  expectOnly(counts, 0, 1)

  counts.fill(0)
  report('detached:leaf-0', 'wt-7', 'orphan-owner')
  expectOnly(counts, 7, 1)

  counts.fill(0)
  vi.setSystemTime(T0 + 60_000)
  report('tab-wt-0:1', 'wt-0', 'steady', T0 + 60_000)
  expect(counts).toEqual(WORKTREES.map(() => 0))

  vi.setSystemTime(T0 + AGENT_STATUS_STALE_AFTER_MS + 1_000)
  useAppStore.setState((s) => ({ agentStatusEpoch: s.agentStatusEpoch + 1 }))
  expectOnly(counts, 7, 1)
  expect(selectIsSleepingWorktree(useAppStore.getState(), 'wt-7')).toBe(true)
  expect(selectIsSleepingWorktree(useAppStore.getState(), 'wt-0')).toBe(false)
})
