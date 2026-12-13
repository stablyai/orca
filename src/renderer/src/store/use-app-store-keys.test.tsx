// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from './index'
import { shallow } from './shallow'
import {
  useAppStoreKey,
  useAppStoreKeys2,
  useAppStoreKeys2When,
  useAppStoreKeys3,
  useAppStoreKeys3When,
  useAppStoreKeyWhen
} from './use-app-store-keys'

describe('useAppStoreKey / useAppStoreKeys2 / useAppStoreKeys3', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('wakes useAppStoreKey only when its subscribed key changes', () => {
    let selectorCalls = 0
    let observed: string | null = null

    function Probe(): null {
      observed = useAppStoreKey('activeTabId', (value) => {
        selectorCalls += 1
        return value
      })
      return null
    }

    render(<Probe />)
    const baselineCalls = selectorCalls
    expect(observed).toBeNull()

    act(() => {
      useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
      useAppStore.setState({ activeWorktreeId: 'wt-other' })
    })
    expect(selectorCalls).toBe(baselineCalls)

    act(() => {
      useAppStore.setState({ activeTabId: 'tab-1' })
    })
    expect(selectorCalls).toBeGreaterThan(baselineCalls)
    expect(observed).toBe('tab-1')
  })

  it('registers zero subscriptions when useAppStoreKeyWhen is disabled and resumes cleanly when enabled', () => {
    const subscribeKeysSpy = vi.spyOn(useAppStore, 'subscribeKeys')
    let selectorCalls = 0
    let observed = 'unset'

    function Probe({ enabled }: { enabled: boolean }): null {
      observed = useAppStoreKeyWhen(
        enabled,
        'activeTabId',
        (value) => {
          selectorCalls += 1
          return value ?? 'none'
        },
        'fallback'
      )
      return null
    }

    const { rerender } = render(<Probe enabled={false} />)
    expect(observed).toBe('fallback')
    expect(subscribeKeysSpy).not.toHaveBeenCalled()
    expect(selectorCalls).toBe(0)

    act(() => {
      useAppStore.setState({ activeTabId: 'tab-2' })
    })
    expect(observed).toBe('fallback')
    expect(selectorCalls).toBe(0)

    rerender(<Probe enabled={true} />)
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(1)
    expect(observed).toBe('tab-2')

    act(() => {
      useAppStore.setState({ activeTabId: 'tab-3' })
    })
    expect(observed).toBe('tab-3')
  })

  it('supports shallow equality on useAppStoreKeys2 and ignores unrelated writes', () => {
    let renders = 0
    let selectorCalls = 0
    let observed: { isTargetTab: boolean; active: string | null } = {
      isTargetTab: false,
      active: null
    }

    function Probe(): null {
      renders += 1
      observed = useAppStoreKeys2(
        'activeTabId',
        'activeWorktreeId',
        (activeTabId, activeWorktreeId) => {
          selectorCalls += 1
          return {
            isTargetTab: activeTabId === 'tab-target',
            active: activeWorktreeId
          }
        },
        shallow
      )
      return null
    }

    render(<Probe />)
    const baselineRenders = renders
    const baselineCalls = selectorCalls

    act(() => {
      useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
    })
    expect(selectorCalls).toBe(baselineCalls)
    expect(renders).toBe(baselineRenders)

    // Subscribed key changed, but shallowly equal result must not re-render.
    act(() => {
      useAppStore.setState({ activeTabId: 'tab-other' })
    })
    expect(selectorCalls).toBeGreaterThan(baselineCalls)
    expect(renders).toBe(baselineRenders)

    act(() => {
      useAppStore.setState({ activeTabId: 'tab-target' })
    })
    expect(renders).toBe(baselineRenders + 1)
    expect(observed).toEqual({ isTargetTab: true, active: null })
  })

  it('gates useAppStoreKeys2When and useAppStoreKeys3When and switches cleanly on dynamic keys', () => {
    const subscribeKeysSpy = vi.spyOn(useAppStore, 'subscribeKeys')
    let observed2: string | null = null
    let observed3 = ''

    function Probe({
      enabled,
      primaryKey,
      tick
    }: {
      enabled: boolean
      primaryKey: 'activeTabId' | 'activeWorktreeId'
      tick: number
    }): null {
      void tick
      observed2 = useAppStoreKeys2When(
        enabled,
        primaryKey,
        'activeWorktreeId',
        (first, second) => first ?? second,
        'disabled'
      )
      observed3 = useAppStoreKeys3(
        'activeTabId',
        'activeWorktreeId',
        'activeRepoId',
        (tabId, worktreeId, repoId) => `${tabId ?? '-'}|${worktreeId ?? '-'}|${repoId ?? '-'}`
      )
      return null
    }

    const { rerender } = render(<Probe enabled={false} primaryKey="activeTabId" tick={0} />)
    expect(observed2).toBe('disabled')
    expect(observed3).toBe('-|-|-')
    // Only useAppStoreKeys3 subscribes while useAppStoreKeys2When is disabled.
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(1)

    rerender(<Probe enabled={true} primaryKey="activeTabId" tick={1} />)
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(2)

    // Re-rendering with unchanged keys must not resubscribe.
    rerender(<Probe enabled={true} primaryKey="activeTabId" tick={2} />)
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(2)

    act(() => {
      useAppStore.setState({ activeWorktreeId: 'wt-inline', activeRepoId: 'repo-1' })
    })
    expect(observed2).toBe('wt-inline')
    expect(observed3).toBe('-|wt-inline|repo-1')

    // Switching key1 dynamically resubscribes to the new key and reads its live value.
    rerender(<Probe enabled={true} primaryKey="activeWorktreeId" tick={3} />)
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(3)
    expect(observed2).toBe('wt-inline')
  })

  it('keeps useAppStoreKeys3When silent when disabled and wakes only on its 3 keys when enabled', () => {
    let calls = 0
    let observed: string | null = null

    function Probe({ enabled }: { enabled: boolean }): null {
      observed = useAppStoreKeys3When(
        enabled,
        'activeTabId',
        'activeWorktreeId',
        'activeRepoId',
        (tab, wt, repo) => {
          calls += 1
          return `${tab ?? ''}:${wt ?? ''}:${repo ?? ''}`
        },
        null
      )
      return null
    }

    const { rerender } = render(<Probe enabled={false} />)
    expect(observed).toBeNull()
    expect(calls).toBe(0)

    rerender(<Probe enabled={true} />)
    const afterEnableCalls = calls
    expect(observed).toBe('::')

    act(() => {
      useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
    })
    expect(calls).toBe(afterEnableCalls)

    act(() => {
      useAppStore.setState({ activeRepoId: 'repo-9' })
    })
    expect(observed).toBe('::repo-9')
  })
})
