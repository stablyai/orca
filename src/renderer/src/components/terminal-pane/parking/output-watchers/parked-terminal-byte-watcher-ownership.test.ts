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
const LEAF_C = '33333333-3333-4333-8333-333333333333'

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

  it('replaces an incoming takeover tab’s stale pre-existing working slot with the outgoing owner’s live idle title and preserves it across silent dispose (STA-21669)', () => {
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

    const ptyId = 'pty-takeover-stale-slot-over-idle'
    const disposeA = startParkedTerminalByteWatcher({
      ptyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true
    })
    let disposeB: (() => void) | null = null
    try {
      emitRawBytes(ptyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)

      // Incoming tab B carries a stale working slot and tab title from earlier.
      useAppStore.setState((state) => ({
        tabsByWorktree: {
          ...state.tabsByWorktree,
          'wt-bg': state.tabsByWorktree['wt-bg']!.map((tab) =>
            tab.id === 'tab-active' ? { ...tab, title: '⠋ Claude Code' } : tab
          )
        },
        runtimePaneTitlesByTabId: {
          ...state.runtimePaneTitlesByTabId,
          'tab-active': { 2: '⠋ Claude Code' }
        }
      }))
      disposeB = startParkedTerminalByteWatcher({
        ptyId,
        tabId: 'tab-active',
        worktreeId: 'wt-bg',
        leafId: LEAF_B,
        paneId: 2,
        drivesTabTitle: true,
        initialTitle: '⠋ Claude Code'
      })

      // Takeover immediately reconciles B's stale slot and status to A's verified idle title.
      const afterTakeover = useAppStore.getState()
      expect(afterTakeover.runtimePaneTitlesByTabId['tab-standby']).toBeUndefined()
      expect(afterTakeover.runtimePaneTitlesByTabId['tab-active']?.[2]).toBe('✳ Claude Code')
      expect(afterTakeover.tabsByWorktree['wt-bg']![1]!.title).toBe('✳ Claude Code')
      expect(
        getWorktreeStatus(
          afterTakeover.tabsByWorktree['wt-bg']!,
          [],
          { 'tab-standby': [ptyId], 'tab-active': [ptyId] },
          afterTakeover.runtimePaneTitlesByTabId
        )
      ).toBe('active')

      // Silent dispose promotes A with the verified idle title and no false completion edge.
      disposeB()
      disposeB = null
      const afterPromotion = useAppStore.getState()
      const standbyTab = afterPromotion.tabsByWorktree['wt-bg']![0]!
      expect(afterPromotion.runtimePaneTitlesByTabId['tab-standby']?.[1]).toBe('✳ Claude Code')
      expect(standbyTab.title).toBe('✳ Claude Code')
      expect(
        getWorktreeStatus(
          [standbyTab],
          [],
          { 'tab-standby': [ptyId] },
          afterPromotion.runtimePaneTitlesByTabId
        )
      ).toBe('active')
      emitRawBytes(ptyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(
        useAppStore.getState().cacheTimerByKey[makePaneKey('tab-standby', LEAF_A)]
      ).toBeUndefined()

      // Once incoming tab B observes a real live working title, promotion carries that live title to A.
      disposeB = startParkedTerminalByteWatcher({
        ptyId,
        tabId: 'tab-active',
        worktreeId: 'wt-bg',
        leafId: LEAF_B,
        paneId: 2,
        drivesTabTitle: false,
        initialTitle: '⠋ Claude Code'
      })
      emitRawBytes(ptyId, '\x1b]0;⠹ Codex\x07')
      vi.advanceTimersByTime(0)
      disposeB()
      disposeB = null
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']?.[1]).toBe('⠹ Codex')
    } finally {
      disposeB?.()
      disposeA()
    }
  })

  it('keeps an untitled outgoing owner clean across unverified takeover chains while still detecting completion on the incoming tab (STA-21669)', () => {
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

    // Silent dispose (including after same-tab re-registration and 3-tab demotion) never seeds an untitled owner from B's unverified working slot.
    seedTwoParkedTabs({
      terminalMainSideEffectAuthority: false,
      promptCacheTimerEnabled: true
    })
    useAppStore.setState((state) => ({
      tabsByWorktree: {
        ...state.tabsByWorktree,
        'wt-bg': [
          ...state.tabsByWorktree['wt-bg']!,
          makeTab({ id: 'tab-third', worktreeId: 'wt-bg', title: 'Terminal 3' })
        ]
      }
    }))
    const chainPtyId = 'pty-takeover-unverified-chain'
    const disposeA = startParkedTerminalByteWatcher({
      ptyId: chainPtyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true
    })
    useAppStore.setState((state) => ({
      runtimePaneTitlesByTabId: {
        ...state.runtimePaneTitlesByTabId,
        'tab-active': { 2: '⠋ Claude Code' }
      }
    }))
    let disposeB1: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId: chainPtyId,
      tabId: 'tab-active',
      worktreeId: 'wt-bg',
      leafId: LEAF_B,
      paneId: 2,
      drivesTabTitle: false,
      initialTitle: '⠋ Claude Code'
    })
    // Same-tab re-registration preserves the unverified flag until a live title arrives.
    let disposeB2: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId: chainPtyId,
      tabId: 'tab-active',
      worktreeId: 'wt-bg',
      leafId: LEAF_B,
      paneId: 2,
      drivesTabTitle: false,
      initialTitle: '⠋ Claude Code'
    })
    let disposeC: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId: chainPtyId,
      tabId: 'tab-third',
      worktreeId: 'wt-bg',
      leafId: LEAF_C,
      paneId: 3,
      drivesTabTitle: true
    })
    try {
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']).toBeUndefined()
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-third']).toBeUndefined()

      disposeC()
      disposeC = null
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']).toBeUndefined()

      disposeB2()
      disposeB2 = null
      disposeB1()
      disposeB1 = null

      const afterChain = useAppStore.getState()
      const standbyTab = afterChain.tabsByWorktree['wt-bg']![0]!
      expect(afterChain.runtimePaneTitlesByTabId['tab-standby']).toBeUndefined()
      expect(standbyTab.title).toBe('Terminal 1')
      expect(
        getWorktreeStatus(
          [standbyTab],
          [],
          { 'tab-standby': [chainPtyId] },
          afterChain.runtimePaneTitlesByTabId
        )
      ).toBe('active')
    } finally {
      disposeC?.()
      disposeB2?.()
      disposeB1?.()
      disposeA()
    }

    // When the outgoing owner has no title and B holds a genuine working title, B's own tracker still fires completion on idle.
    seedTwoParkedTabs({
      terminalMainSideEffectAuthority: false,
      promptCacheTimerEnabled: true
    })
    const liveCompletionPtyId = 'pty-takeover-incoming-completion'
    const disposeUntitledA = startParkedTerminalByteWatcher({
      ptyId: liveCompletionPtyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true
    })
    useAppStore.setState((state) => ({
      runtimePaneTitlesByTabId: {
        ...state.runtimePaneTitlesByTabId,
        'tab-active': { 2: '⠋ Claude Code' }
      }
    }))
    let disposeWorkingB: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId: liveCompletionPtyId,
      tabId: 'tab-active',
      worktreeId: 'wt-bg',
      leafId: LEAF_B,
      paneId: 2,
      drivesTabTitle: false,
      initialTitle: '⠋ Claude Code'
    })
    try {
      emitRawBytes(liveCompletionPtyId, '\x1b]0;✳ Claude Code\x07')
      vi.advanceTimersByTime(0)
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-active']?.[2]).toBe(
        '✳ Claude Code'
      )
      expect(typeof useAppStore.getState().cacheTimerByKey[makePaneKey('tab-active', LEAF_B)]).toBe(
        'number'
      )

      disposeWorkingB()
      disposeWorkingB = null
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']?.[1]).toBe(
        '✳ Claude Code'
      )
    } finally {
      disposeWorkingB?.()
      disposeUntitledA()
    }

    // External clear on an unverified takeover tab before dispose leaves the promoted untitled owner clean.
    seedTwoParkedTabs({ terminalMainSideEffectAuthority: false })
    const clearUnverifiedPtyId = 'pty-takeover-clear-unverified'
    const disposeClearA = startParkedTerminalByteWatcher({
      ptyId: clearUnverifiedPtyId,
      tabId: 'tab-standby',
      worktreeId: 'wt-bg',
      leafId: LEAF_A,
      paneId: 1,
      drivesTabTitle: true
    })
    useAppStore.setState((state) => ({
      runtimePaneTitlesByTabId: {
        ...state.runtimePaneTitlesByTabId,
        'tab-active': { 2: '⠋ Claude Code' }
      }
    }))
    let disposeClearB: (() => void) | null = startParkedTerminalByteWatcher({
      ptyId: clearUnverifiedPtyId,
      tabId: 'tab-active',
      worktreeId: 'wt-bg',
      leafId: LEAF_B,
      paneId: 2,
      drivesTabTitle: false,
      initialTitle: '⠋ Claude Code'
    })
    try {
      useAppStore.getState().clearRuntimePaneTitle('tab-active', 2)
      disposeClearB()
      disposeClearB = null
      expect(useAppStore.getState().runtimePaneTitlesByTabId['tab-standby']).toBeUndefined()
      expect(useAppStore.getState().tabsByWorktree['wt-bg']![0]!.title).toBe('Terminal 1')
    } finally {
      disposeClearB?.()
      disposeClearA()
    }
  })
})
