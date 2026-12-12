// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createChunkedStore } from '@/store/create-chunked-store'
import { useAppStoreKey, useAppStoreKeys } from '@/store/use-app-store-keys'
import { ensureKeyedStoreSync } from './keyed-store-sync'
import { subscribeReleasedLayoutInputs } from '@/components/terminal/workbench/released-layout-inputs'
import { getMostUrgentPromptCacheStartedAt } from '@/components/sidebar/workspace-card/activity/prompt-cache-timer-selection'
import { usePromptCacheCountdownStartedAt } from '@/components/sidebar/workspace-card/activity/CacheTimer'
import { useIsWorktreePickingSendTarget } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-send-targets'

const PAIR_KEYS = ['activeTabId', 'activeWorktreeId'] as const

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
      useAppStoreKeys(PAIR_KEYS, (s) => {
        selectorCalls += 1
        return s.activeTabId === worktreeId || s.activeWorktreeId === worktreeId
      })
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

  it('keeps released-layout-inputs and keyed-store-sync off wildcard store notifications', () => {
    const subscribeSpy = vi.spyOn(useAppStore, 'subscribe')
    const subscribeKeysSpy = vi.spyOn(useAppStore, 'subscribeKeys')

    const unsub = subscribeReleasedLayoutInputs('wt-a', () => {})
    expect(subscribeSpy).not.toHaveBeenCalled()
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(1)
    unsub()

    const isolatedStore = createChunkedStore<{
      sortEpoch: number
      runtimePaneTitlesByTabId: Record<string, string>
      tabsByWorktree: Record<string, never[]>
      unifiedTabsByWorktree: Record<string, never[]>
      lastTerminalInputAtByPaneKey: Record<string, number>
    }>()(() => ({
      sortEpoch: 0,
      runtimePaneTitlesByTabId: {},
      tabsByWorktree: {},
      unifiedTabsByWorktree: {},
      lastTerminalInputAtByPaneKey: {}
    }))
    const isoSub = vi.spyOn(isolatedStore, 'subscribe')
    const isoSubKeys = vi.spyOn(isolatedStore, 'subscribeKeys')
    ensureKeyedStoreSync(isolatedStore)
    expect(isoSub).not.toHaveBeenCalled()
    expect(isoSubKeys).toHaveBeenCalledTimes(1)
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
})
