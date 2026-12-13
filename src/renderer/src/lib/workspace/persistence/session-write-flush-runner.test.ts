import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../../store/types'
import { createSessionWriteFlushRunner } from './session-write-flush-runner'

function makeState(activeTabId: string | null): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AppState fixture for flush-runner scheduling invariants.
  return {
    hydrationSucceeded: true,
    workspaceSessionReady: true,
    activeTabId,
    repos: [],
    worktreesByRepo: {},
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    openFiles: [],
    editorDrafts: {},
    markdownFrontmatterVisible: {},
    activeFileIdByWorktree: {},
    activeTabTypeByWorktree: {},
    strandedEditorDrafts: {},
    browserTabsByWorktree: {},
    browserPagesByWorkspace: {},
    browserAnnotationsByPageId: {},
    remoteBrowserPageHandlesByPageId: {},
    activeBrowserTabIdByWorktree: {},
    browserUrlHistory: [],
    workspaceDocHistory: [],
    activeGroupIdByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    unifiedTabsByWorktree: {},
    lastVisitedAtByWorktreeId: {}
  } as unknown as AppState
}

describe('createSessionWriteFlushRunner interaction deferral and bounded maxWait', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('defers an unsent debounced write while pane interactions arrive within interactionQuietMs and builds from fresh state once quiet', () => {
    let state = makeState('tab-1')
    let lastInteractionAt: number | null = null
    const persisted: (string | null | undefined)[] = []

    const runner = createSessionWriteFlushRunner({
      store: { getState: () => state },
      persist: ({ patch }) => {
        persisted.push(patch.activeTabId)
      },
      debounceMs: 150,
      interactionQuietMs: 450,
      maxWaitMs: 2_000,
      getLastInteractionAt: () => lastInteractionAt,
      evaluateState: () => {}
    })

    // Initial dirty change arms the normal 150 ms debounce.
    runner.markPending('activeTabId', 'whole')
    runner.armFlushTimer()

    // Interaction arrives before the 150 ms debounce expires (at +100 ms).
    vi.advanceTimersByTime(100)
    lastInteractionAt = Date.now()
    state = makeState('tab-2')
    runner.markPending('activeTabId', 'whole')

    // At +150 ms the original debounce timer fires, sees the recent interaction, and re-arms instead of flushing.
    vi.advanceTimersByTime(50)
    expect(persisted).toEqual([])
    expect(runner.hasPending()).toBe(true)
    expect(runner.hasTimer()).toBe(true)

    // Another interaction 250 ms later (within the 450 ms quiet window) keeps deferring and coalescing.
    vi.advanceTimersByTime(250)
    lastInteractionAt = Date.now()
    state = makeState('tab-3')
    runner.markPending('activeTabId', 'whole')

    vi.advanceTimersByTime(300)
    expect(persisted).toEqual([])

    // Once 450 ms of quiet passes after the last interaction, the write flushes once with the latest state.
    vi.advanceTimersByTime(150)
    expect(persisted).toEqual(['tab-3'])
    expect(runner.hasPending()).toBe(false)
    runner.dispose()
  })

  it('bounds deferral at maxWaitMs from the first dirty change under continuous interactions', () => {
    let state = makeState('tab-0')
    let lastInteractionAt: number | null = Date.now()
    const persisted: (string | null | undefined)[] = []

    const runner = createSessionWriteFlushRunner({
      store: { getState: () => state },
      persist: ({ patch }) => {
        persisted.push(patch.activeTabId)
      },
      debounceMs: 150,
      interactionQuietMs: 450,
      maxWaitMs: 1_000,
      getLastInteractionAt: () => lastInteractionAt,
      evaluateState: () => {}
    })

    runner.markPending('activeTabId', 'whole')
    runner.armFlushTimer()

    // Pace interactions every 200 ms — shorter than interactionQuietMs (450 ms).
    for (let step = 1; step <= 4; step += 1) {
      vi.advanceTimersByTime(200)
      lastInteractionAt = Date.now()
      state = makeState(`tab-${step}`)
      runner.markPending('activeTabId', 'whole')
      runner.armFlushTimer()
    }
    // 800 ms elapsed: still deferred below maxWaitMs (1000 ms).
    expect(persisted).toEqual([])

    // Reaching 1000 ms from the first dirty change flushes despite the recent interaction.
    vi.advanceTimersByTime(200)
    expect(persisted).toEqual(['tab-4'])
    expect(runner.hasPending()).toBe(false)
    runner.dispose()
  })

  it('flushNow bypasses interaction deferral for lifecycle durability', async () => {
    const state = makeState('tab-1')
    const lastInteractionAt = Date.now()
    const persisted: (string | null | undefined)[] = []

    const runner = createSessionWriteFlushRunner({
      store: { getState: () => state },
      persist: ({ patch }) => {
        persisted.push(patch.activeTabId)
      },
      debounceMs: 150,
      interactionQuietMs: 450,
      maxWaitMs: 2_000,
      getLastInteractionAt: () => lastInteractionAt,
      evaluateState: () => {}
    })

    runner.markPending('activeTabId', 'whole')
    runner.armFlushTimer()

    // Still well inside the quiet window, but flushNow must persist immediately.
    vi.advanceTimersByTime(50)
    expect(persisted).toEqual([])

    await runner.flushNow()
    expect(persisted).toEqual(['tab-1'])
    expect(runner.hasPending()).toBe(false)
    runner.dispose()
  })

  it('keeps normal debounceMs save latency when there is no recent interaction', () => {
    const state = makeState('tab-idle')
    const persisted: (string | null | undefined)[] = []

    const runner = createSessionWriteFlushRunner({
      store: { getState: () => state },
      persist: ({ patch }) => {
        persisted.push(patch.activeTabId)
      },
      debounceMs: 150,
      interactionQuietMs: 450,
      maxWaitMs: 2_000,
      getLastInteractionAt: () => null,
      evaluateState: () => {}
    })

    runner.markPending('activeTabId', 'whole')
    runner.armFlushTimer()

    vi.advanceTimersByTime(149)
    expect(persisted).toEqual([])

    vi.advanceTimersByTime(1)
    expect(persisted).toEqual(['tab-idle'])
    runner.dispose()
  })
})
