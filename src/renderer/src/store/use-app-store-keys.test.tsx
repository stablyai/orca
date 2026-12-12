// @vitest-environment happy-dom
import { useLayoutEffect } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from './index'
import { useShallow } from './shallow'
import {
  useAppStoreKey,
  useAppStoreKeys,
  useAppStoreKeysWhen,
  useAppStoreKeyWhen
} from './use-app-store-keys'

const MULTI_KEYS = ['activeTabId', 'activeWorktreeId'] as const

describe('useAppStoreKey / useAppStoreKeys', () => {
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

  it('composes useAppStoreKeys with useShallow and ignores unrelated writes', () => {
    let renders = 0
    let selectorCalls = 0
    let observed: { isTargetTab: boolean; active: string | null } = {
      isTargetTab: false,
      active: null
    }

    function Probe(): null {
      renders += 1
      observed = useAppStoreKeys(
        MULTI_KEYS,
        useShallow((s) => {
          selectorCalls += 1
          return {
            isTargetTab: s.activeTabId === 'tab-target',
            active: s.activeWorktreeId
          }
        })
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

  it('gates useAppStoreKeysWhen and avoids subscription churn for inline key tuples', () => {
    const subscribeKeysSpy = vi.spyOn(useAppStore, 'subscribeKeys')
    let observed: string | null = null

    function Probe({ enabled, tick }: { enabled: boolean; tick: number }): null {
      void tick
      observed = useAppStoreKeysWhen(
        enabled,
        ['activeTabId', 'activeWorktreeId'],
        (s) => s.activeTabId ?? s.activeWorktreeId,
        'disabled'
      )
      return null
    }

    const { rerender } = render(<Probe enabled={false} tick={0} />)
    expect(observed).toBe('disabled')
    expect(subscribeKeysSpy).not.toHaveBeenCalled()

    rerender(<Probe enabled={true} tick={1} />)
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(1)

    // Re-rendering with a fresh inline array literal containing the same keys must not resubscribe.
    rerender(<Probe enabled={true} tick={2} />)
    expect(subscribeKeysSpy).toHaveBeenCalledTimes(1)

    act(() => {
      useAppStore.setState({ activeWorktreeId: 'wt-inline' })
    })
    expect(observed).toBe('wt-inline')
  })

  it('keeps frozen identity-stable slices across unrelated writes and isolates unsubscribed keys', () => {
    let layoutEffectRuns = 0
    let observedSlice: { readonly activeTabId: string | null } | null = null
    let observedSliceKeys: string[] = []
    let observedUnsubscribed: unknown = 'sentinel'

    function IdentityProbe(): null {
      const slice = useAppStoreKeysWhen(true, ['activeTabId'], (s) => s, null)
      observedSlice = slice
      observedSliceKeys = slice ? Object.keys(slice) : []
      observedUnsubscribed = slice ? Reflect.get(slice, 'activeWorktreeId') : 'missing'
      useLayoutEffect(() => {
        layoutEffectRuns += 1
        // Unrelated store write must not invalidate the identity-selected slice or loop.
        useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
      }, [slice])
      return null
    }

    act(() => {
      useAppStore.setState({ activeTabId: 'tab-x', activeWorktreeId: 'wt-secret' })
    })
    const { rerender } = render(<IdentityProbe />)
    const initialSlice = observedSlice
    expect(layoutEffectRuns).toBe(1)
    expect(observedSliceKeys).toEqual(['activeTabId'])
    expect(observedUnsubscribed).toBeUndefined()
    expect(Object.isFrozen(initialSlice)).toBe(true)

    rerender(<IdentityProbe />)
    expect(observedSlice).toBe(initialSlice)
    expect(layoutEffectRuns).toBe(1)
  })

  it('rejects dynamic/union key tuples, wide arrays, and unsubscribed reads at compile time', () => {
    function TypeChecks({ flag }: { flag: boolean }): null {
      const unionKeys = flag ? (['activeTabId'] as const) : (['activeWorktreeId'] as const)
      // @ts-expect-error union key tuples are rejected at the keys parameter
      useAppStoreKeys(unionKeys, () => null)

      const unionElementKey = flag ? 'activeWorktreeId' : 'activeTabId'
      // @ts-expect-error union-valued tuple elements are rejected at the keys parameter
      useAppStoreKeys([unionElementKey], () => null)

      const wideKeys: ('activeTabId' | 'activeWorktreeId')[] = ['activeTabId']
      // @ts-expect-error non-tuple arrays are rejected at the keys parameter
      useAppStoreKeys(wideKeys, () => null)

      const variadicKeys: readonly ['activeTabId', ...'activeWorktreeId'[]] = ['activeTabId']
      // @ts-expect-error variadic tuples are rejected at the keys parameter
      useAppStoreKeysWhen(true, variadicKeys, () => null, null)

      useAppStoreKeys(['activeTabId'], (s) => {
        // @ts-expect-error omitted keys cannot be read even inside Boolean(...)
        void Boolean(s.activeWorktreeId)
        // @ts-expect-error slice properties are readonly
        s.activeTabId = 'mutated'
        return s.activeTabId
      })
      return null
    }

    expect(typeof TypeChecks).toBe('function')
  })
})
