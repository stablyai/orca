import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import { getWorktreeStatus } from '@/lib/workspace/activity/worktree-status'
import { startParkedTerminalByteWatcher } from './parked-terminal-byte-watcher'
import { ptyDataSidecars } from '../../pty-transport/shutdown/pty-shutdown-data-suspension'
import {
  enqueueTerminalSideEffectBatch,
  flushPendingTerminalSideEffectBatches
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

function emitRawBytes(ptyId: string, data: string): void {
  for (const listener of ptyDataSidecars.get(ptyId) ?? []) {
    listener(data)
  }
}

afterEach(() => {
  flushPendingTerminalSideEffectBatches()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('parked terminal byte-watcher ownership', () => {
  it('clears demoted standby runtime titles and avoids seeding promoted byte-mode watchers with stale working titles (STA-21583)', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      api: {
        pty: {
          onData: () => () => {},
          onReplay: () => () => {},
          onExit: () => () => {},
          setHiddenRendererPty: vi.fn()
        }
      }
    })
    seedTwoParkedTabs({
      terminalMainSideEffectAuthority: false,
      promptCacheTimerEnabled: true
    })

    const ptyId = 'pty-shared-standby-title'
    const disposeStandby = startParkedTerminalByteWatcher({
      ptyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true,
      initialTitle: '⠋ Claude Code'
    })

    let disposeActive: (() => void) | null = null
    try {
      // Standby writes a live working title while active.
      emitRawBytes(ptyId, '\x1b]0;⠙ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']?.[1]).toBe(
        '⠙ Claude Code'
      )

      const sortEpochBeforeDemotion = useAppStore.getState().sortEpoch

      // Another parked tab sharing the same PTY takes ownership and demotes tab-standby.
      disposeActive = startParkedTerminalByteWatcher({
        ptyId,
        tabId: 'tab-active',
        worktreeId: 'wt-bg',
        leafId: LEAF_B,
        paneId: 2,
        drivesTabTitle: false
      })

      // Demoted standby must not retain stale working status, while the new active owner inherits live status immediately.
      const afterDemotion = useAppStore.getState()
      const standbyTab = afterDemotion.tabsByWorktree['wt-bg']![0]!
      const activeTab = afterDemotion.tabsByWorktree['wt-bg']![1]!
      expect(afterDemotion.runtimePaneTitlesByTabId['tab-standby']).toBeUndefined()
      expect(standbyTab.title).toBe('Claude Code')
      expect(afterDemotion.runtimePaneTitlesByTabId['tab-active']?.[2]).toBe('⠙ Claude Code')
      expect(
        getWorktreeStatus(
          [standbyTab],
          [],
          { 'tab-standby': [ptyId] },
          afterDemotion.runtimePaneTitlesByTabId
        )
      ).toBe('active')
      expect(
        getWorktreeStatus(
          [standbyTab, activeTab],
          [],
          { 'tab-standby': [ptyId], 'tab-active': [ptyId] },
          afterDemotion.runtimePaneTitlesByTabId
        )
      ).toBe('working')
      expect(afterDemotion.sortEpoch).toBeGreaterThan(sortEpochBeforeDemotion)

      // Active tab finishes the turn cleanly.
      emitRawBytes(ptyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']?.[2]).toBe(
        '✳ Claude Code'
      )

      // Closing the active tab promotes tab-standby; byte-mode promotion must not inherit stale working state.
      disposeActive()
      disposeActive = null
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']).toBeUndefined()

      const standbyPaneKey = makePaneKey('tab-standby', LEAF_A)
      emitRawBytes(ptyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(useAppStore.getState().cacheTimerByKey[standbyPaneKey]).toBeUndefined()

      // Mid-turn handoff in byte mode transfers live working status and seeds the tracker so completion still fires.
      disposeActive = startParkedTerminalByteWatcher({
        ptyId,
        tabId: 'tab-active',
        worktreeId: 'wt-bg',
        leafId: LEAF_B,
        paneId: 2,
        drivesTabTitle: false
      })
      emitRawBytes(ptyId, '\x1b]0;⠹ Claude Code\x07')
      vi.advanceTimersByTime(0)
      disposeActive()
      disposeActive = null
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']?.[1]).toBe(
        '⠹ Claude Code'
      )
      expect(
        getWorktreeStatus(
          [useAppStore.getState().tabsByWorktree['wt-bg']![0]!],
          [],
          { 'tab-standby': [ptyId] },
          useAppStore.getState().runtimePaneTitlesByTabId
        )
      ).toBe('working')
      emitRawBytes(ptyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(typeof useAppStore.getState().cacheTimerByKey[standbyPaneKey]).toBe('number')
    } finally {
      disposeActive?.()
      disposeStandby()
    }

    // Pre-park working title on a tab demoted before its watcher writes must clear pane slot and tab.title,
    // while still preserving the working seed across a silent tenure so promotion catches completion.
    const preParkPtyId = 'pty-shared-pre-park-title'
    seedTwoParkedTabs({
      terminalMainSideEffectAuthority: false,
      promptCacheTimerEnabled: true
    })
    useAppStore.setState((state) => ({
      tabsByWorktree: {
        ...state.tabsByWorktree,
        'wt-bg': state.tabsByWorktree['wt-bg']!.map((tab) =>
          tab.id === 'tab-standby' ? { ...tab, title: '⠋ Claude Code' } : tab
        )
      },
      runtimePaneTitlesByTabId: { 'tab-standby': { 1: '⠋ Claude Code' } }
    }))
    const disposePreStandby = startParkedTerminalByteWatcher({
      ptyId: preParkPtyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true,
      initialTitle: '⠋ Claude Code'
    })
    let disposePreActive: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId: preParkPtyId,
      tabId: 'tab-active',
      worktreeId: 'wt-bg',
      leafId: LEAF_B,
      paneId: 2,
      drivesTabTitle: false
    })
    try {
      const afterPreDemotion = useAppStore.getState()
      const preStandbyTab = afterPreDemotion.tabsByWorktree['wt-bg']![0]!
      expect(afterPreDemotion.runtimePaneTitlesByTabId['tab-standby']).toBeUndefined()
      expect(preStandbyTab.title).toBe('Claude Code')
      expect(
        getWorktreeStatus(
          [preStandbyTab],
          [],
          { 'tab-standby': [preParkPtyId] },
          afterPreDemotion.runtimePaneTitlesByTabId
        )
      ).toBe('active')

      // Tab B disposes without observing any titles; promoted tab A still detects completion.
      disposePreActive()
      disposePreActive = null
      const preStandbyPaneKey = makePaneKey('tab-standby', LEAF_A)
      emitRawBytes(preParkPtyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(typeof useAppStore.getState().cacheTimerByKey[preStandbyPaneKey]).toBe('number')
    } finally {
      disposePreActive?.()
      disposePreStandby()
    }

    // External clear before dispose (e.g. tab close / PTY exit) must never resurrect an older working title onto the promoted tab.
    const externalClearPtyId = 'pty-shared-external-clear-before-dispose'
    seedTwoParkedTabs({ terminalMainSideEffectAuthority: false })
    const disposeSurviving = startParkedTerminalByteWatcher({
      ptyId: externalClearPtyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true
    })
    let disposeClosingWithInitial: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId: externalClearPtyId,
      tabId: 'tab-active',
      worktreeId: 'wt-bg',
      leafId: LEAF_B,
      paneId: 2,
      drivesTabTitle: false,
      initialTitle: '⠋ Claude Code'
    })
    try {
      emitRawBytes(externalClearPtyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']?.[2]).toBe(
        '✳ Claude Code'
      )

      useAppStore.getState().clearRuntimePaneTitle('tab-active', 2)
      disposeClosingWithInitial()
      disposeClosingWithInitial = null

      const afterExternalClear = useAppStore.getState()
      const survivingTab = afterExternalClear.tabsByWorktree['wt-bg']![0]!
      expect(afterExternalClear.runtimePaneTitlesByTabId['tab-standby']).toBeUndefined()
      expect(survivingTab.title).toBe('Terminal 1')
      expect(
        getWorktreeStatus(
          [survivingTab],
          [],
          { 'tab-standby': [externalClearPtyId] },
          afterExternalClear.runtimePaneTitlesByTabId
        )
      ).toBe('active')
    } finally {
      disposeClosingWithInitial?.()
      disposeSurviving()
    }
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
})
