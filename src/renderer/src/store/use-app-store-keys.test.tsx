// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { selectEphemeralVmWorkspaceWaking } from './slices/ephemeral-vm/ephemeral-vm-lifecycle'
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

  it('rejects union elements, union tuples, widened arrays, and unsubscribed Partial reads at compile time and isolates runtime slices', () => {
    function TypeChecks({ flag }: { flag: boolean }): null {
      const unionKeys = flag ? (['activeTabId'] as const) : (['activeWorktreeId'] as const)
      useAppStoreKeys(unionKeys, (s) => {
        // @ts-expect-error union key tuple cannot guarantee activeTabId is subscribed
        const tabId: string | null = s.activeTabId
        // @ts-expect-error union key tuple cannot guarantee activeWorktreeId is subscribed
        const worktreeId: string | null = s.activeWorktreeId
        return [tabId, worktreeId]
      })

      const unionElementKey = flag ? 'activeWorktreeId' : 'activeTabId'
      useAppStoreKeys([unionElementKey], (s) => {
        // @ts-expect-error union-valued tuple element cannot guarantee activeTabId is subscribed
        const tabId: string | null = s.activeTabId
        return tabId
      })

      const overlapKeys = flag
        ? (['settings', 'activeTabId'] as const)
        : (['settings', 'activeWorktreeId'] as const)
      useAppStoreKeysWhen(
        true,
        overlapKeys,
        (s) => {
          const compact: boolean = s.settings?.compactWorktreeCards === true
          // @ts-expect-error activeTabId is not guaranteed across both union branches
          const tabId: string | null = s.activeTabId
          return [compact, tabId]
        },
        null
      )

      const wideKeys: ('activeTabId' | 'activeWorktreeId')[] = ['activeTabId']
      useAppStoreKeys(wideKeys, (s) => {
        // @ts-expect-error non-tuple arrays cannot guarantee any specific key is subscribed
        const tabId: string | null = s.activeTabId
        return tabId
      })

      const variadicKeys: readonly ['activeTabId', ...'activeWorktreeId'[]] = ['activeTabId']
      useAppStoreKeys(variadicKeys, (s) => {
        const tabId: string | null = s.activeTabId
        // @ts-expect-error rest elements of a variadic tuple are not guaranteed to be subscribed
        const worktreeId: string | null = s.activeWorktreeId
        return [tabId, worktreeId]
      })

      useAppStoreKeys(['ephemeralVmRuntimesByWorkspaceId'], (s) =>
        // @ts-expect-error Partial selector reading unsubscribed wakingEphemeralVmWorkspaceIds is rejected
        selectEphemeralVmWorkspaceWaking(s, 'w')
      )
      return null
    }

    expect(typeof TypeChecks).toBe('function')

    let observedSliceKeys: string[] = []
    let observedUnsubscribed: unknown = 'sentinel'
    function RuntimeSliceProbe(): null {
      useAppStoreKeys(['activeTabId'], (s) => {
        observedSliceKeys = Object.keys(s)
        observedUnsubscribed = Reflect.get(s, 'activeWorktreeId')
        return s.activeTabId
      })
      return null
    }

    act(() => {
      useAppStore.setState({ activeTabId: 'tab-x', activeWorktreeId: 'wt-secret' })
    })
    render(<RuntimeSliceProbe />)
    expect(observedSliceKeys).toEqual(['activeTabId'])
    expect(observedUnsubscribed).toBeUndefined()
  })
})
