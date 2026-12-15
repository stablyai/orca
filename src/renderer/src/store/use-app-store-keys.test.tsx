// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { useAppStore } from './index'
import { AppStateViewContext } from './retained-views/app-state-view'
import { useAppStoreKey, useAppStoreEntry, useAppStoreFieldsWhen } from './use-app-store-keys'

describe('typed app store subscriptions', () => {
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

  it('keeps useAppStoreFieldsWhen silent when disabled and wakes only on its 3 keys when enabled', () => {
    let calls = 0
    let observed: string | null = null

    function Probe({ enabled }: { enabled: boolean }): null {
      observed = useAppStoreFieldsWhen(
        enabled,
        ['activeTabId', 'activeWorktreeId', 'activeRepoId'],
        ({ activeTabId: tab, activeWorktreeId: wt, activeRepoId: repo }) => {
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

  it('resumes the current ID from live state after a frozen view or a disabled subscription', () => {
    useAppStore.setState({ notificationsMutedByWorktree: { a: true, b: false } })
    const frozen = create(() => useAppStore.getState())
    let observed: boolean | undefined
    function Probe({ id }: { id: string | null }): null {
      observed = useAppStoreEntry('notificationsMutedByWorktree', id)
      return null
    }
    const view = (id: string | null, retained = false) => (
      <AppStateViewContext.Provider value={retained ? frozen : null}>
        <Probe id={id} />
      </AppStateViewContext.Provider>
    )
    const { rerender } = render(view('a'))
    expect(observed).toBe(true)
    rerender(view('b', true))
    act(() => {
      useAppStore.setState({ notificationsMutedByWorktree: { b: true } })
    })
    expect(observed).toBe(false)
    rerender(view('b'))
    expect(observed).toBe(true)
    act(() => {
      useAppStore.setState({ notificationsMutedByWorktree: {} })
    })
    expect(observed).toBeUndefined()
    rerender(view(null))
    act(() => {
      useAppStore.setState({ notificationsMutedByWorktree: { b: true } })
    })
    expect(observed).toBeUndefined()
    rerender(view('b'))
    expect(observed).toBe(true)
  })
})
