import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { TerminalSideEffectBatch } from '../../../../../../shared/terminal/output/terminal-side-effect-facts'
import type { AgentStatus } from '../../../../../../shared/agent-status/title/agent-title-core'
import { isDecorativeAgentTitleFrameChange } from '../../../../../../shared/agent-status/title/agent-decorative-title-signature'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import { resolveExplicitTerminalTitleAgentType } from '../../../../../../shared/agent-status/title/terminal-title-agent-type'
import { createAgentCompletionTitleObserver } from '../../agent-completion/agent-completion-title-observer'
import { syncedPaneTitleFields } from '@/store/terminals/tabs/presentation/renderer-owned-pane-title'
import { addMountedPanes } from '@/runtime/sync-runtime-graph/main-owned-terminal-list'
import {
  dispatchTerminalSideEffectBatch,
  dispatchTerminalSideEffectBatches,
  enqueueTerminalSideEffectBatch,
  flushPendingTerminalSideEffectBatches,
  registerTerminalSideEffectFactConsumer
} from './terminal-side-effect-facts-handler'

afterEach(() => {
  flushPendingTerminalSideEffectBatches()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('foreground-changed facts', () => {
  it('routes runtime input to the input path and a host notice to the foreground path', () => {
    // CLI input must reach the pane as input, so a command pane paces it on its slow re-check (#46045).
    const onRuntimeInput = vi.fn()
    const onForegroundChanged = vi.fn()
    const unregister = registerTerminalSideEffectFactConsumer({
      ptyId: 'pty-1',
      callbacks: { onRuntimeInput, onForegroundChanged }
    })

    dispatchTerminalSideEffectBatch({
      ptyId: 'pty-1',
      seq: 1,
      facts: [{ kind: 'foreground-changed', input: true }]
    })
    expect(onRuntimeInput).toHaveBeenCalledTimes(1)
    expect(onForegroundChanged).not.toHaveBeenCalled()

    dispatchTerminalSideEffectBatch({
      ptyId: 'pty-1',
      seq: 2,
      facts: [{ kind: 'foreground-changed' }]
    })
    expect(onForegroundChanged).toHaveBeenCalledTimes(1)
    expect(onRuntimeInput).toHaveBeenCalledTimes(1)
    unregister()
  })
})

describe('mode-2031 state in (re)attach snapshots', () => {
  it('re-seeds from the snapshot until a live 2031 fact outdates it', () => {
    const onMode2031Restore = vi.fn()
    const onMode2031Unsubscribe = vi.fn()
    const unregister = registerTerminalSideEffectFactConsumer({
      ptyId: 'pty-2031-stale',
      callbacks: { onMode2031Restore, onMode2031Unsubscribe }
    })
    const snapshot = {
      ptyId: 'pty-2031-stale',
      seq: 4,
      replay: true,
      facts: [],
      mode2031Subscribed: true as const
    }
    dispatchTerminalSideEffectBatch(snapshot)
    expect(onMode2031Restore).toHaveBeenCalledTimes(1)

    // The program withdrew after main took a snapshot; that slower reply must not re-subscribe it.
    dispatchTerminalSideEffectBatch({
      ptyId: 'pty-2031-stale',
      seq: 5,
      facts: [{ kind: '2031-unsubscribe' }]
    })
    dispatchTerminalSideEffectBatch(snapshot)
    expect(onMode2031Unsubscribe).toHaveBeenCalledTimes(1)
    expect(onMode2031Restore).toHaveBeenCalledTimes(1)
    unregister()
  })
})

type ReplayEvent =
  | { type: 'working'; ptyId: string }
  | { type: 'idle'; ptyId: string; title: string; status?: string; staleClear?: boolean }
  | { type: 'bell'; ptyId: string }
  | { type: 'exited'; ptyId: string }
  | { type: 'command-finished'; ptyId: string; exitCode: number | null; observedPaneTitle?: string }
  | { type: 'title-completion'; ptyId: string; title: string }
  | { type: 'agent-startup'; ptyId: string; agent: string }

function createPaneTitlePolicyTracker(ptyId: string, events: ReplayEvent[]) {
  let lastStatus: AgentStatus | null = null
  let agentEvidence = false
  let pendingTitle: string | null = null
  const observer = createAgentCompletionTitleObserver({
    getLastStatus: () => lastStatus,
    setLastStatus: (status) => {
      lastStatus = status
    },
    hasAgentEvidence: () => agentEvidence,
    establishAgentEvidence: () => {
      agentEvidence = true
    },
    recordPaneActivity: () => {},
    recordTitleWorking: () => true,
    holdTitleCompletionPending: (title) => {
      pendingTitle = title
    },
    hasPendingTitle: () => pendingTitle !== null,
    dropPendingTitle: () => {
      pendingTitle = null
    },
    claimTitleCompletion: () => true,
    dispatchTitleCompletion: (title) => {
      events.push({ type: 'title-completion', ptyId, title })
    }
  })
  return (rawTitle: string, staleWorkingTitleClear?: boolean) => {
    if (!staleWorkingTitleClear) {
      const explicitAgent = resolveExplicitTerminalTitleAgentType(rawTitle)
      if (explicitAgent) {
        events.push({ type: 'agent-startup', ptyId, agent: explicitAgent })
      }
      observer.observeTitle(rawTitle)
    }
  }
}

function makeRecordedCorpus(): TerminalSideEffectBatch[] {
  return [
    // Multi-title decorative run within a single batch: only the last title in the run should commit.
    {
      ptyId: 'pty-a',
      seq: 10,
      facts: [
        { kind: 'title', normalizedTitle: '⠋ Claude Code', rawTitle: '⠋ Claude Code' },
        { kind: 'title', normalizedTitle: '⠙ Claude Code', rawTitle: '⠙ Claude Code' },
        { kind: 'title', normalizedTitle: '⠹ Claude Code', rawTitle: '⠹ Claude Code' },
        { kind: 'agent-working' }
      ]
    },
    // Title-only working -> idle -> working run with no non-title fact between them: must preserve the idle transition for completion tracking.
    {
      ptyId: 'pty-a',
      seq: 14,
      facts: [
        { kind: 'title', normalizedTitle: '⠸ Claude Code', rawTitle: '⠸ Claude Code' },
        { kind: 'title', normalizedTitle: '✳ Claude Code', rawTitle: '✳ Claude Code' },
        { kind: 'title', normalizedTitle: '⠼ Claude Code', rawTitle: '⠼ Claude Code' }
      ]
    },
    // Storm-style semantic step changes across two PTYs (same working classification: collapses to last).
    {
      ptyId: 'pty-b',
      seq: 11,
      facts: [
        { kind: 'title', normalizedTitle: 'agent ⠋ step 40', rawTitle: 'agent ⠋ step 40' },
        { kind: 'title', normalizedTitle: 'agent ⠙ step 80', rawTitle: 'agent ⠙ step 80' }
      ]
    },
    // Background split pane on the same tab as pty-a (does not drive tab title), including explicit agent startup followed by shell return.
    {
      ptyId: 'pty-a-split',
      seq: 12,
      facts: [
        { kind: 'title', normalizedTitle: 'Claude Code', rawTitle: 'Claude Code' },
        { kind: 'title', normalizedTitle: 'cargo test', rawTitle: 'cargo test' }
      ]
    },
    // Interleaved working -> idle -> bell -> shell command finish in one batch.
    {
      ptyId: 'pty-a',
      seq: 20,
      facts: [
        { kind: 'title', normalizedTitle: '⠴ Claude Code', rawTitle: '⠴ Claude Code' },
        { kind: 'title', normalizedTitle: '✳ Claude Code', rawTitle: '✳ Claude Code' },
        { kind: 'agent-idle', title: '✳ Claude Code', status: 'idle' },
        { kind: 'bell' },
        { kind: 'title', normalizedTitle: 'zsh', rawTitle: 'zsh' },
        { kind: 'agent-exited' },
        { kind: 'command-finished', exitCode: 0 }
      ]
    },
    // Stale replay snapshot must be rejected once live seq advanced.
    {
      ptyId: 'pty-a',
      seq: 15,
      replay: true,
      facts: [{ kind: 'title', normalizedTitle: 'stale title', rawTitle: 'stale title' }]
    },
    // Stale-working clear preserves flag and updates title without triggering idle completion.
    {
      ptyId: 'pty-b',
      seq: 30,
      facts: [
        { kind: 'title', normalizedTitle: 'agent ⠹ step 120', rawTitle: 'agent ⠹ step 120' },
        {
          kind: 'title',
          normalizedTitle: 'agent step 120',
          rawTitle: 'agent step 120',
          staleWorkingTitleClear: true
        },
        { kind: 'agent-idle', title: 'agent step 120', staleWorkingTitleClear: true }
      ]
    }
  ]
}

describe('batched side-effect title replay equivalence', () => {
  it('matches the unbatched per-fact path on final store titles, transitions, and callback order', () => {
    const corpus = makeRecordedCorpus()

    // Seed two identical stores: one driven by the unbatched reference model, one by the real batched dispatcher.
    const buildStore = () => {
      const store = createTestStore()
      const tabA = makeTab({ id: 'tab-a', worktreeId: 'wt-1', title: 'Terminal 1' })
      const tabB = makeTab({ id: 'tab-b', worktreeId: 'wt-2', title: 'Terminal 1' })
      seedStore(store, {
        activeWorktreeId: 'wt-1',
        tabsByWorktree: { 'wt-1': [tabA], 'wt-2': [tabB] },
        unifiedTabsByWorktree: {
          'wt-1': [
            makeUnifiedTab({
              id: 'tab-a',
              entityId: 'tab-a',
              groupId: 'g-1',
              worktreeId: 'wt-1',
              label: 'Terminal 1'
            })
          ],
          'wt-2': [
            makeUnifiedTab({
              id: 'tab-b',
              entityId: 'tab-b',
              groupId: 'g-2',
              worktreeId: 'wt-2',
              label: 'Terminal 1'
            })
          ]
        },
        runtimePaneTitlesByTabId: {}
      })
      return store
    }

    const paneConfigByPtyId: Record<
      string,
      { tabId: string; paneId: number; alsoTabTitle: boolean }
    > = {
      'pty-a': { tabId: 'tab-a', paneId: 1, alsoTabTitle: true },
      'pty-a-split': { tabId: 'tab-a', paneId: 2, alsoTabTitle: false },
      'pty-b': { tabId: 'tab-b', paneId: 1, alsoTabTitle: true }
    }

    // 1. Reference unbatched execution (applies every fact one by one, driving real completion/startup observers).
    const refStore = buildStore()
    const refEvents: ReplayEvent[] = []
    const refPolicyByPtyId = Object.fromEntries(
      Object.keys(paneConfigByPtyId).map((ptyId) => [
        ptyId,
        createPaneTitlePolicyTracker(ptyId, refEvents)
      ])
    )
    const refLastLiveSeq = new Map<string, number>()
    let refWrites = 0
    const unsubRef = refStore.subscribe(() => {
      refWrites += 1
    })
    const applyRefTitle = (
      ptyId: string,
      title: string,
      rawTitle: string,
      staleWorkingTitleClear?: boolean
    ): void => {
      const cfg = paneConfigByPtyId[ptyId]!
      refStore.getState().setRuntimePaneTitle(cfg.tabId, cfg.paneId, title, {
        alsoTabTitle: cfg.alsoTabTitle,
        rawTitle
      })
      refPolicyByPtyId[ptyId]!(rawTitle, staleWorkingTitleClear)
    }
    for (const batch of corpus) {
      if (batch.replay) {
        const lastSeq = refLastLiveSeq.get(batch.ptyId)
        if (lastSeq !== undefined && batch.seq <= lastSeq) {
          continue
        }
        for (const fact of batch.facts) {
          if (fact.kind === 'title') {
            applyRefTitle(batch.ptyId, fact.normalizedTitle, fact.rawTitle)
          }
        }
        continue
      }
      for (const fact of batch.facts) {
        if (fact.kind === 'title') {
          refLastLiveSeq.set(batch.ptyId, batch.seq)
          applyRefTitle(
            batch.ptyId,
            fact.normalizedTitle,
            fact.rawTitle,
            fact.staleWorkingTitleClear
          )
        } else if (fact.kind === 'agent-working') {
          refEvents.push({ type: 'working', ptyId: batch.ptyId })
        } else if (fact.kind === 'agent-idle') {
          refEvents.push({
            type: 'idle',
            ptyId: batch.ptyId,
            title: fact.title,
            ...(fact.status ? { status: fact.status } : {}),
            ...(fact.staleWorkingTitleClear ? { staleClear: true } : {})
          })
        } else if (fact.kind === 'bell') {
          refEvents.push({ type: 'bell', ptyId: batch.ptyId })
        } else if (fact.kind === 'agent-exited') {
          refEvents.push({ type: 'exited', ptyId: batch.ptyId })
        } else if (fact.kind === 'command-finished') {
          const cfg = paneConfigByPtyId[batch.ptyId]!
          refEvents.push({
            type: 'command-finished',
            ptyId: batch.ptyId,
            exitCode: fact.exitCode,
            observedPaneTitle: refStore.getState().runtimePaneTitlesByTabId[cfg.tabId]?.[cfg.paneId]
          })
        }
      }
    }
    unsubRef()

    // 2. Real batched execution through dispatchTerminalSideEffectBatch.
    const batchedStore = buildStore()
    const batchedEvents: ReplayEvent[] = []
    let batchedWrites = 0
    const unsubBatched = batchedStore.subscribe(() => {
      batchedWrites += 1
    })
    const unregisters = Object.entries(paneConfigByPtyId).map(([ptyId, cfg]) => {
      const observeTitlePolicy = createPaneTitlePolicyTracker(ptyId, batchedEvents)
      return registerTerminalSideEffectFactConsumer({
        ptyId,
        callbacks: {
          onTitleChange: (normalizedTitle, rawTitle, meta) => {
            batchedStore.getState().setRuntimePaneTitle(cfg.tabId, cfg.paneId, normalizedTitle, {
              alsoTabTitle: cfg.alsoTabTitle,
              rawTitle
            })
            observeTitlePolicy(rawTitle, meta?.staleWorkingTitleClear)
          },
          onAgentBecameWorking: () => batchedEvents.push({ type: 'working', ptyId }),
          onAgentBecameIdle: (title, meta) =>
            batchedEvents.push({
              type: 'idle',
              ptyId,
              title,
              ...(meta?.status ? { status: meta.status } : {}),
              ...(meta?.staleWorkingTitleClear ? { staleClear: true } : {})
            }),
          onBell: () => batchedEvents.push({ type: 'bell', ptyId }),
          onAgentExited: () => batchedEvents.push({ type: 'exited', ptyId }),
          onCommandFinished: (exitCode) =>
            batchedEvents.push({
              type: 'command-finished',
              ptyId,
              exitCode,
              observedPaneTitle:
                batchedStore.getState().runtimePaneTitlesByTabId[cfg.tabId]?.[cfg.paneId]
            })
        }
      })
    })

    try {
      for (const batch of corpus) {
        dispatchTerminalSideEffectBatch(batch)
      }
    } finally {
      for (const unregister of unregisters) {
        unregister()
      }
      unsubBatched()
    }

    // Compare completion/transition sequences (ignoring repeated same-agent startup calls inside collapsed decorative runs) and exact store state.
    const filterNonStartup = (list: ReplayEvent[]) =>
      list.filter((event) => event.type !== 'agent-startup')
    expect(filterNonStartup(batchedEvents)).toEqual(filterNonStartup(refEvents))
    // Both title-only working->idle->working and explicit idle completions fired.
    expect(batchedEvents.filter((event) => event.type === 'title-completion')).toEqual([
      { type: 'title-completion', ptyId: 'pty-a', title: '✳ Claude Code' },
      { type: 'title-completion', ptyId: 'pty-a', title: '✳ Claude Code' }
    ])
    // Explicit agent startup on pty-a-split survived even though it was followed immediately by a shell title in the same batch.
    expect(
      batchedEvents.some(
        (event) =>
          event.type === 'agent-startup' &&
          event.ptyId === 'pty-a-split' &&
          event.agent === 'claude'
      )
    ).toBe(true)
    expect(batchedStore.getState().runtimePaneTitlesByTabId).toEqual(
      refStore.getState().runtimePaneTitlesByTabId
    )
    expect(batchedStore.getState().tabsByWorktree['wt-1']![0]!.title).toBe(
      refStore.getState().tabsByWorktree['wt-1']![0]!.title
    )
    expect(batchedStore.getState().tabsByWorktree['wt-2']![0]!.title).toBe(
      refStore.getState().tabsByWorktree['wt-2']![0]!.title
    )
    expect(batchedStore.getState().unifiedTabsByWorktree['wt-1']![0]!.label).toBe(
      refStore.getState().unifiedTabsByWorktree['wt-1']![0]!.label
    )
    expect(batchedStore.getState().unifiedTabsByWorktree['wt-2']![0]!.label).toBe(
      refStore.getState().unifiedTabsByWorktree['wt-2']![0]!.label
    )
    // Multi-title runs collapsed to fewer store writes than unbatched per-fact writes.
    expect(batchedWrites).toBeLessThan(refWrites)
  })

  it('coalesces cross-PTY title bursts into one store write while flushing immediately before non-title facts', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: 'wt-1',
      tabsByWorktree: {
        'wt-1': [makeTab({ id: 'tab-1', worktreeId: 'wt-1', title: 'Terminal 1' })],
        'wt-2': [makeTab({ id: 'tab-2', worktreeId: 'wt-2', title: 'Terminal 1' })],
        'wt-3': [makeTab({ id: 'tab-3', worktreeId: 'wt-3', title: 'Terminal 1' })]
      },
      unifiedTabsByWorktree: {
        'wt-1': [
          makeUnifiedTab({ id: 'tab-1', entityId: 'tab-1', groupId: 'g-1', worktreeId: 'wt-1' })
        ],
        'wt-2': [
          makeUnifiedTab({ id: 'tab-2', entityId: 'tab-2', groupId: 'g-2', worktreeId: 'wt-2' })
        ],
        'wt-3': [
          makeUnifiedTab({ id: 'tab-3', entityId: 'tab-3', groupId: 'g-3', worktreeId: 'wt-3' })
        ]
      },
      runtimePaneTitlesByTabId: {}
    })

    let storeWrites = 0
    const unsub = store.subscribe(() => {
      storeWrites += 1
    })
    const idleObservedTitles: string[] = []
    const unregisters = [1, 2, 3].map((index) =>
      registerTerminalSideEffectFactConsumer({
        ptyId: `burst-pty-${index}`,
        callbacks: {
          onTitleChange: (title, rawTitle) => {
            store.getState().setRuntimePaneTitle(`tab-${index}`, 1, title, {
              alsoTabTitle: true,
              rawTitle
            })
          },
          onAgentBecameIdle: () => {
            idleObservedTitles.push(
              store.getState().runtimePaneTitlesByTabId[`tab-${index}`]?.[1] ?? ''
            )
          }
        }
      })
    )

    try {
      // Leading edge flushes immediately (1 write).
      enqueueTerminalSideEffectBatch({
        ptyId: 'burst-pty-1',
        seq: 1,
        facts: [{ kind: 'title', normalizedTitle: 'agent ⠋ step 40', rawTitle: 'agent ⠋ step 40' }]
      })
      expect(storeWrites).toBe(1)

      // Subsequent title-only batches within the burst window coalesce into a single write.
      vi.advanceTimersByTime(5)
      enqueueTerminalSideEffectBatch({
        ptyId: 'burst-pty-2',
        seq: 1,
        facts: [{ kind: 'title', normalizedTitle: 'agent ⠋ step 40', rawTitle: 'agent ⠋ step 40' }]
      })
      vi.advanceTimersByTime(5)
      enqueueTerminalSideEffectBatch({
        ptyId: 'burst-pty-3',
        seq: 1,
        facts: [{ kind: 'title', normalizedTitle: 'agent ⠋ step 40', rawTitle: 'agent ⠋ step 40' }]
      })
      vi.advanceTimersByTime(5)
      enqueueTerminalSideEffectBatch({
        ptyId: 'burst-pty-2',
        seq: 2,
        facts: [{ kind: 'title', normalizedTitle: 'agent ⠙ step 80', rawTitle: 'agent ⠙ step 80' }]
      })
      expect(storeWrites).toBe(1)

      vi.advanceTimersByTime(35)
      expect(storeWrites).toBe(2)
      expect(store.getState().tabsByWorktree['wt-2']![0]!.title).toBe('agent ⠙ step 80')
      expect(store.getState().tabsByWorktree['wt-3']![0]!.title).toBe('agent ⠋ step 40')

      // A non-title fact flushes any queued title immediately before running.
      vi.advanceTimersByTime(5)
      enqueueTerminalSideEffectBatch({
        ptyId: 'burst-pty-1',
        seq: 2,
        facts: [{ kind: 'title', normalizedTitle: '✳ Claude Code', rawTitle: '✳ Claude Code' }]
      })
      expect(storeWrites).toBe(2)
      enqueueTerminalSideEffectBatch({
        ptyId: 'burst-pty-1',
        seq: 3,
        facts: [{ kind: 'agent-idle', title: '✳ Claude Code', status: 'idle' }]
      })
      expect(idleObservedTitles).toEqual(['✳ Claude Code'])
      expect(storeWrites).toBe(3)
    } finally {
      for (const unregister of unregisters) {
        unregister()
      }
      unsub()
    }
  })

  it('keeps tabsByWorktree and sortEpoch untouched when the decorative gate key is unchanged', () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: 'wt-active',
      tabsByWorktree: {
        'wt-bg': [makeTab({ id: 'tab-bg', worktreeId: 'wt-bg', title: '⠋ Claude Code' })]
      },
      unifiedTabsByWorktree: {
        'wt-bg': [
          makeUnifiedTab({
            id: 'tab-bg',
            entityId: 'tab-bg',
            groupId: 'g-bg',
            worktreeId: 'wt-bg',
            label: '⠋ Claude Code'
          })
        ]
      },
      runtimePaneTitlesByTabId: {},
      sortEpoch: 5
    })

    const initialTabs = store.getState().tabsByWorktree
    const initialUnified = store.getState().unifiedTabsByWorktree
    expect(isDecorativeAgentTitleFrameChange('⠋ Claude Code', '⠙ Claude Code')).toBe(true)

    // First spinner frame populates an empty pane slot (null -> working classification change):
    // tabsByWorktree stays untouched because the tab title already has the same decorative key,
    // while sortEpoch still bumps for the pane's agent classification transition.
    store.getState().setRuntimePaneTitle('tab-bg', 1, '⠙ Claude Code', { alsoTabTitle: true })
    expect(store.getState().runtimePaneTitlesByTabId['tab-bg']).toEqual({ 1: '⠙ Claude Code' })
    expect(store.getState().tabsByWorktree).toBe(initialTabs)
    expect(store.getState().unifiedTabsByWorktree).toBe(initialUnified)
    expect(store.getState().sortEpoch).toBe(6)

    // Subsequent spinner frames with the same decorative key are complete no-ops (tabsByWorktree and sortEpoch untouched).
    const paneTitlesAfterFirst = store.getState().runtimePaneTitlesByTabId
    let writesOnRepeat = 0
    const unsub = store.subscribe(() => {
      writesOnRepeat += 1
    })
    store.getState().setRuntimePaneTitle('tab-bg', 1, '⠹ Claude Code', { alsoTabTitle: true })
    unsub()
    expect(writesOnRepeat).toBe(0)
    expect(store.getState().runtimePaneTitlesByTabId).toBe(paneTitlesAfterFirst)
    expect(store.getState().tabsByWorktree).toBe(initialTabs)
    expect(store.getState().sortEpoch).toBe(6)

    // A semantic transition updates tabsByWorktree, unifiedTabsByWorktree, and sortEpoch.
    expect(detectAgentStatusFromTitle('✳ Claude Code')).toBe('idle')
    store.getState().setRuntimePaneTitle('tab-bg', 1, '✳ Claude Code', { alsoTabTitle: true })
    expect(store.getState().runtimePaneTitlesByTabId['tab-bg']).toEqual({ 1: '✳ Claude Code' })
    expect(store.getState().tabsByWorktree['wt-bg']![0]!.title).toBe('✳ Claude Code')
    expect(store.getState().unifiedTabsByWorktree['wt-bg']![0]!.label).toBe('✳ Claude Code')
    expect(store.getState().sortEpoch).toBe(7)
  })

  it('tracks paneTitleAuthoritativeRevision in store state across record clones and drops it on ordinary title writes', () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: 'wt-1',
      tabsByWorktree: {
        'wt-1': [makeTab({ id: 'tab-1', worktreeId: 'wt-1', title: '⠋ Claude Code' })]
      },
      unifiedTabsByWorktree: {
        'wt-1': [
          makeUnifiedTab({
            id: 'tab-1',
            entityId: 'tab-1',
            groupId: 'g-1',
            worktreeId: 'wt-1',
            label: '⠋ Claude Code'
          })
        ]
      },
      runtimePaneTitlesByTabId: {}
    })

    const readFields = (paneId: number) => {
      const state = store.getState()
      return syncedPaneTitleFields(
        state.runtimePaneTitlesByTabId['tab-1'],
        state.runtimePaneTitleAuthoritativeRevisionByTabId['tab-1'],
        paneId
      )
    }

    store.getState().setRuntimePaneTitle('tab-1', 1, '⠋ Claude Code', { alsoTabTitle: true })
    expect(readFields(1)).toEqual({ paneTitle: '⠋ Claude Code' })

    // Renderer-owned clear sets a monotonic revision in plain store state.
    store.getState().setRuntimePaneTitle('tab-1', 1, 'Terminal 1', {
      alsoTabTitle: true,
      syncRuntimeGraph: true
    })
    const firstClear = readFields(1)
    expect(firstClear.paneTitle).toBe('Terminal 1')
    expect(typeof firstClear.paneTitleAuthoritativeRevision).toBe('number')

    // Cloning the inner pane-title record (e.g. hibernation, drafts, tab creation) between the clear
    // and the next graph sync must keep paneTitleAuthoritativeRevision intact.
    const prevInnerRecord = store.getState().runtimePaneTitlesByTabId['tab-1']
    store.setState((state) => ({
      runtimePaneTitlesByTabId: {
        ...state.runtimePaneTitlesByTabId,
        'tab-1': { ...state.runtimePaneTitlesByTabId['tab-1'] }
      }
    }))
    expect(store.getState().runtimePaneTitlesByTabId['tab-1']).not.toBe(prevInnerRecord)
    expect(readFields(1)).toEqual(firstClear)
    const mountedGraph: {
      mountedLeaves?: {
        tabId: string
        leafId: string
        paneRuntimeId: number
        paneTitle?: string | null
        paneTitleAuthoritativeRevision?: number
      }[]
    } = {}
    addMountedPanes(mountedGraph, 'tab-1', [{ id: 1, leafId: 'leaf-1' }], store.getState())
    expect(mountedGraph.mountedLeaves?.[0]).toMatchObject({
      paneTitle: 'Terminal 1',
      paneTitleAuthoritativeRevision: firstClear.paneTitleAuthoritativeRevision
    })

    // A subsequent ordinary OSC write drops the authoritative revision.
    store.getState().setRuntimePaneTitle('tab-1', 1, '⠙ Claude Code', { alsoTabTitle: true })
    expect(readFields(1)).toEqual({ paneTitle: '⠙ Claude Code' })

    // A second renderer-owned clear bumps the revision strictly higher even when the title string repeats.
    store.getState().setRuntimePaneTitle('tab-1', 1, 'Terminal 1', {
      alsoTabTitle: true,
      syncRuntimeGraph: true
    })
    const secondClear = readFields(1)
    expect(secondClear.paneTitle).toBe('Terminal 1')
    expect(secondClear.paneTitleAuthoritativeRevision).toBeGreaterThan(
      firstClear.paneTitleAuthoritativeRevision!
    )
  })

  it('uses owner-aware classification so Hermes, jcode, and Pi/OMP/Grok provider transitions are never coalesced', () => {
    const cases: {
      ptyId: string
      owner: 'hermes' | 'jcode' | 'omp' | 'grok'
      titles: { rawTitle: string; normalizedTitle: string }[]
    }[] = [
      {
        ptyId: 'pty-hermes-coalesce',
        owner: 'hermes',
        titles: [
          { rawTitle: '⏳ fix tests', normalizedTitle: '⏳ fix tests' },
          { rawTitle: '✓ fix tests', normalizedTitle: '✓ fix tests' },
          { rawTitle: '⚠ fix tests', normalizedTitle: '⚠ fix tests' }
        ]
      },
      {
        ptyId: 'pty-jcode-coalesce',
        owner: 'jcode',
        titles: [
          { rawTitle: 'jcode Puppy · work ~10s', normalizedTitle: 'jcode Puppy · work ~10s' },
          { rawTitle: 'jcode Puppy · last ~10s', normalizedTitle: 'jcode Puppy · last ~10s' },
          { rawTitle: 'jcode Puppy · work ~12s', normalizedTitle: 'jcode Puppy · work ~12s' }
        ]
      },
      {
        ptyId: 'pty-omp-coalesce',
        owner: 'omp',
        titles: [
          { rawTitle: '⠋ Pi', normalizedTitle: '⠋ Pi' },
          { rawTitle: 'π - orca', normalizedTitle: 'π - orca' },
          { rawTitle: '⠙ Pi', normalizedTitle: '⠙ Pi' }
        ]
      },
      {
        ptyId: 'pty-grok-coalesce',
        owner: 'grok',
        titles: [
          { rawTitle: '⠋ - thinking - grok', normalizedTitle: '⠋ Grok' },
          {
            rawTitle: '⚠ Action required - ⠋ - waiting - grok',
            normalizedTitle: 'Grok - action required'
          },
          { rawTitle: '⠙ - thinking - grok', normalizedTitle: '⠋ Grok' }
        ]
      }
    ]

    for (const testCase of cases) {
      const delivered: string[] = []
      const unregister = registerTerminalSideEffectFactConsumer({
        ptyId: testCase.ptyId,
        getOwnerAgentType: () => testCase.owner,
        callbacks: {
          onTitleChange: (_normalized, rawTitle) => {
            delivered.push(rawTitle)
          }
        }
      })
      try {
        dispatchTerminalSideEffectBatches(
          testCase.titles.map((title, index) => ({
            ptyId: testCase.ptyId,
            seq: index + 1,
            facts: [{ kind: 'title', ...title }]
          }))
        )
        expect(delivered).toEqual(testCase.titles.map((entry) => entry.rawTitle))
      } finally {
        unregister()
      }
    }
  })
})
