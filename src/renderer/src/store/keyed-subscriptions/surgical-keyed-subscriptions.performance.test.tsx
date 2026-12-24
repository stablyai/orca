// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { useAppStoreKey, useAppStoreFields } from '@/store/use-app-store-keys'
import { subscribeReleasedLayoutInputs } from '@/components/terminal/workbench/released-layout-inputs'
import { getMostUrgentPromptCacheStartedAt } from '@/components/sidebar/workspace-card/activity/prompt-cache-timer-selection'
import { usePromptCacheCountdownStartedAt } from '@/components/sidebar/workspace-card/activity/CacheTimer'
import { useAgentRowConversationName } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { useIsWorktreePickingSendTarget } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-send-targets'

describe('surgical keyed subscription performance contracts', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('causes zero selector evaluations across 50 mounted key-scoped hooks on unrelated writes', () => {
    const CARDS = 50
    let selectorCalls = 0

    function CardProbe({ worktreeId }: { worktreeId: string }): null {
      useAppStoreKey('activeTabId', (id) => {
        selectorCalls += 1
        return id === worktreeId
      })
      useAppStoreFields(
        ['activeTabId', 'activeWorktreeId'],
        ({ activeTabId, activeWorktreeId }) => {
          selectorCalls += 1
          return activeTabId === worktreeId || activeWorktreeId === worktreeId
        }
      )
      useIsWorktreePickingSendTarget(worktreeId, true)
      usePromptCacheCountdownStartedAt(worktreeId, true)
      return null
    }

    render(
      <>
        {Array.from({ length: CARDS }, (_, i) => (
          <CardProbe key={i} worktreeId={`wt-${i}`} />
        ))}
      </>
    )
    selectorCalls = 0

    for (let i = 0; i < 25; i += 1) {
      act(() => {
        useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
      })
    }
    expect(selectorCalls).toBe(0)
  })

  it('keeps released-layout-inputs off wildcard store notifications', () => {
    const subscribeSpy = vi.spyOn(useAppStore, 'subscribe')
    const subscribeKeysSpy = vi.spyOn(useAppStore, 'subscribeKeys')

    const unsub = subscribeReleasedLayoutInputs('wt-a', () => {})
    expect(subscribeSpy).not.toHaveBeenCalled()
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(1)
    unsub()
  })

  it('indexes cacheTimerByKey once per immutable snapshot instead of rescanning per worktree', () => {
    const TAB_COUNT = 200
    const cacheTimerByKey: Record<string, number | null> = {}
    let getterReads = 0
    for (let i = 0; i < TAB_COUNT; i += 1) {
      const startedAt = 10_000 + i
      Object.defineProperty(cacheTimerByKey, `tab-${i}:pane-1`, {
        enumerable: true,
        get: () => {
          getterReads += 1
          return startedAt
        }
      })
    }

    // 50 worktree cards querying the same cacheTimerByKey snapshot must only read each entry once.
    for (let card = 0; card < 50; card += 1) {
      const result = getMostUrgentPromptCacheStartedAt(
        [{ id: `tab-${card}` }, { id: `tab-${card + 50}` }],
        cacheTimerByKey
      )
      expect(result).toBe(10_000 + card)
    }
    expect(getterReads).toBe(TAB_COUNT)
  })

  // Guards #54085: rows of a split tab re-rendered on every live title of their sibling pane.
  it('renders only the retitled pane of a split tab', () => {
    const leafIds = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
    const tab = {
      id: 'split-tab',
      ptyId: null,
      worktreeId: 'wt-split',
      title: '✳ First',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    useAppStore.setState({
      tabsByWorktree: { 'wt-split': [tab] },
      runtimePaneTitlesByTabId: { 'split-tab': { 1: '✳ First', 2: '✳ Second' } },
      terminalLayoutsByTabId: {
        'split-tab': {
          root: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', leafId: leafIds[0]! },
            second: { type: 'leaf', leafId: leafIds[1]! }
          },
          activeLeafId: leafIds[0]!,
          expandedLeafId: null
        }
      }
    })
    const renders = [0, 0]
    const rows = leafIds.map((leafId, index) => {
      const paneKey = `split-tab:${leafId}`
      const row: DashboardAgentRow = {
        paneKey,
        tab,
        agentType: 'claude',
        state: 'done',
        startedAt: 1,
        rowSource: 'live',
        runtimePaneId: index + 1,
        entry: {
          paneKey,
          agentType: 'claude',
          state: 'done',
          prompt: '',
          stateStartedAt: 1,
          stateHistory: [],
          updatedAt: 1
        }
      }
      return renderHook(() => {
        renders[index]! += 1
        return useAgentRowConversationName(row)
      })
    })
    renders.fill(0)

    for (const title of ['✳ Alpha', '✳ Bravo', '✳ Charlie']) {
      act(() => {
        useAppStore.getState().setRuntimePaneTitle('split-tab', 1, title, { alsoTabTitle: true })
      })
    }

    expect(renders).toEqual([3, 0])
    expect(rows.map((row) => row.result.current)).toEqual(['Charlie', 'Second'])
  })
})
