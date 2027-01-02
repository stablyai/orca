import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import {
  clearTerminalProviderGoneSessions,
  markTerminalProviderSessionBound,
  probeTerminalProviderGoneSessions
} from '@/components/terminal/provider-snapshots/terminal-provider-gone-sessions'
import { terminalProviderAllowsParking } from '@/components/terminal/provider-snapshots/terminal-provider-snapshot-capability'
import { isEvictionExemptTerminalTab } from '../retention/terminal-eviction-exempt-tabs'
import { startParkedTerminalByteWatcher } from './parked-terminal-byte-watcher'
import {
  enqueueTerminalSideEffectBatch,
  flushPendingTerminalSideEffectBatches,
  registerTerminalSideEffectFactConsumer
} from '../../pty-transport/output/terminal-side-effect-facts-handler'

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'

function seedTwoParkedTabs(settings: Partial<GlobalSettings> | null): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const tabStandby = makeTab({ id: 'tab-standby', worktreeId: 'wt-bg', title: 'Terminal 1' })
  const tabActive = makeTab({ id: 'tab-active', worktreeId: 'wt-bg', title: 'Terminal 2' })
  useAppStore.setState({
    activeWorktreeId: 'wt-other',
    settings: settings ? createGlobalSettingsFixture(settings) : null,
    tabsByWorktree: { 'wt-bg': [tabStandby, tabActive] },
    unifiedTabsByWorktree: {
      'wt-bg': [
        makeUnifiedTab({
          id: 'tab-standby',
          entityId: 'tab-standby',
          groupId: 'g-bg',
          worktreeId: 'wt-bg',
          label: 'Terminal 1'
        }),
        makeUnifiedTab({
          id: 'tab-active',
          entityId: 'tab-active',
          groupId: 'g-bg',
          worktreeId: 'wt-bg',
          label: 'Terminal 2'
        })
      ]
    },
    runtimePaneTitlesByTabId: {},
    cacheTimerByKey: {},
    sortEpoch: 1
  })
}

afterEach(() => {
  flushPendingTerminalSideEffectBatches()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('parked terminal byte-watcher ownership', () => {
  it('allows only ordinary eviction while a restored terminal is confirmed gone', async ({
    onTestFinished
  }) => {
    onTestFinished(() => {
      clearTerminalProviderGoneSessions()
    })
    const worktreeId = 'repo::/wt'
    const ptyId = 'repo::/wt@@ended'
    const tab = { id: 'restored', ptyId }
    useAppStore.setState({
      terminalLayoutsByTabId: {
        restored: {
          root: { type: 'leaf', leafId: LEAF_A },
          activeLeafId: LEAF_A,
          expandedLeafId: null
        }
      }
    })
    const exempt = () => isEvictionExemptTerminalTab(tab, worktreeId, terminalProviderAllowsParking)
    const probe = probeTerminalProviderGoneSessions([ptyId], async () => [ptyId])
    expect(exempt()).toBe(true)
    await probe
    expect(exempt()).toBe(false)
    expect(isEvictionExemptTerminalTab(tab, worktreeId)).toBe(true)
    markTerminalProviderSessionBound(ptyId)
    expect(exempt()).toBe(true)
  })

  it('delivers queued burst title facts across shared-PTY handoff and solo dispose without bouncing the hidden gate (STA-21584)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const setHiddenRendererPty = vi.fn()
    const snapshotResolvers: ((
      value: {
        ptyId: string
        seq: number
        facts: { kind: 'title'; normalizedTitle: string; rawTitle: string }[]
      } | null
    ) => void)[] = []
    const getSideEffectSnapshot = vi.fn(
      () =>
        new Promise<{
          ptyId: string
          seq: number
          facts: { kind: 'title'; normalizedTitle: string; rawTitle: string }[]
        } | null>((resolve) => {
          snapshotResolvers.push(resolve)
        })
    )
    vi.stubGlobal('window', {
      api: {
        pty: {
          onData: () => () => {},
          onReplay: () => () => {},
          onExit: () => () => {},
          setHiddenRendererPty,
          getSideEffectSnapshot
        }
      }
    })
    seedTwoParkedTabs(null)

    const ptyId = 'pty-handoff-burst-flush'
    const disposeStandby = startParkedTerminalByteWatcher({
      ptyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true
    })
    let disposeClosing: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId,
      tabId: 'tab-active',
      worktreeId: 'wt-bg',
      leafId: LEAF_B,
      paneId: 2,
      drivesTabTitle: false
    })

    try {
      expect(setHiddenRendererPty).toHaveBeenCalledTimes(1)
      expect(setHiddenRendererPty).toHaveBeenCalledWith(ptyId, true)

      // Leading edge flushes immediately to tab-active.
      enqueueTerminalSideEffectBatch({
        ptyId,
        seq: 1,
        facts: [{ kind: 'title', normalizedTitle: '⠋ Claude Code', rawTitle: '⠋ Claude Code' }]
      })
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']?.[2]).toBe(
        '⠋ Claude Code'
      )

      // Second title within the 33ms burst window stays queued when tab-active disposes and hands off.
      vi.advanceTimersByTime(5)
      enqueueTerminalSideEffectBatch({
        ptyId,
        seq: 2,
        facts: [{ kind: 'title', normalizedTitle: '✳ Claude Code', rawTitle: '✳ Claude Code' }]
      })

      disposeClosing()
      disposeClosing = null

      // Zero hidden-gate IPC bounce during handoff, and promoted tab-standby receives the queued burst title.
      expect(setHiddenRendererPty).toHaveBeenCalledTimes(1)
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']).toBeUndefined()
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']?.[1]).toBe(
        '✳ Claude Code'
      )
      expect(useAppStore.getState().tabsByWorktree['wt-bg']?.[0]?.title).toBe('✳ Claude Code')

      // An older async snapshot replay must not overwrite the handed-off seq 2 live title.
      for (const resolve of snapshotResolvers) {
        resolve({
          ptyId,
          seq: 1,
          facts: [{ kind: 'title', normalizedTitle: 'Stale replay', rawTitle: 'Stale replay' }]
        })
      }
      await Promise.resolve()
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']?.[1]).toBe(
        '✳ Claude Code'
      )

      // Solo dispose with a queued burst title must still flush into active callbacks before stopping.
      vi.advanceTimersByTime(40)
      enqueueTerminalSideEffectBatch({
        ptyId,
        seq: 3,
        facts: [{ kind: 'title', normalizedTitle: '⠋ Claude Code', rawTitle: '⠋ Claude Code' }]
      })
      vi.advanceTimersByTime(5)
      enqueueTerminalSideEffectBatch({
        ptyId,
        seq: 4,
        facts: [
          {
            kind: 'title',
            normalizedTitle: 'Final solo title',
            rawTitle: 'Final solo title'
          }
        ]
      })

      disposeStandby()
      expect(useAppStore.getState().tabsByWorktree['wt-bg']?.[0]?.title).toBe('Final solo title')
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']).toBeUndefined()
      expect(setHiddenRendererPty).toHaveBeenLastCalledWith(ptyId, false)
    } finally {
      disposeClosing?.()
      disposeStandby()
    }
  })

  it('does not revive a withdrawn light/dark subscription from an older snapshot', async () => {
    const snapshot = { seq: 5, facts: [{ kind: '2031-subscribe' }] }
    vi.stubGlobal('window', {
      api: {
        pty: {
          getSideEffectSnapshot: (ptyId: string) => Promise.resolve({ ...snapshot, ptyId })
        }
      }
    })
    const restored: string[] = []
    const register = (ptyId: string) =>
      registerTerminalSideEffectFactConsumer({
        ptyId,
        restoreTitleOnRegister: true,
        callbacks: { onMode2031Restored: () => restored.push(ptyId) }
      })
    const unregister = [register('pty-withdrew'), register('pty-subscribed')]
    enqueueTerminalSideEffectBatch({
      ptyId: 'pty-withdrew',
      seq: 10,
      facts: [{ kind: '2031-unsubscribe' }]
    })
    await Promise.resolve()

    expect(restored).toEqual(['pty-subscribed'])
    unregister.forEach((stop) => stop())
  })
})
