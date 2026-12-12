// @vitest-environment happy-dom
import { StrictMode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFieldKeyedStore } from './create-field-keyed-store'
import { useShallow } from './shallow'
import {
  installStoreListenerCensus,
  readStoreListenerCount
} from './diagnostics/store-listener-census'

type DemoState = {
  alpha: number
  beta: string
  flag: boolean
  optional?: number
  extra?: string
  nested: { count: number }
  incrementAlpha: () => void
}

function makeDemoStore() {
  return createFieldKeyedStore<DemoState>()((set) => ({
    alpha: 1,
    beta: 'a',
    flag: false,
    optional: 10,
    nested: { count: 0 },
    incrementAlpha: () => set((s) => ({ alpha: s.alpha + 1 }))
  }))
}

describe('createFieldKeyedStore invariants', () => {
  it('preserves immutable previous snapshots and full plain-object reflection parity', () => {
    const store = makeDemoStore()
    const s0 = store.getState()
    expect(Object.getPrototypeOf(s0)).toBe(Object.prototype)
    expect(Object.keys(s0)).toEqual([
      'alpha',
      'beta',
      'flag',
      'optional',
      'nested',
      'incrementAlpha'
    ])
    expect(Object.hasOwn(s0, 'alpha')).toBe(true)
    expect(Object.hasOwn(s0, 'extra')).toBe(false)
    expect('alpha' in s0).toBe(true)
    expect({ ...s0 }.alpha).toBe(1)

    const seen: { prevAlpha: number; nextAlpha: number }[] = []
    store.subscribe((next, prev) => {
      seen.push({ prevAlpha: prev.alpha, nextAlpha: next.alpha })
    })

    s0.incrementAlpha()
    const s1 = store.getState()
    expect(s0.alpha).toBe(1)
    expect(s1.alpha).toBe(2)
    expect(seen).toEqual([{ prevAlpha: 1, nextAlpha: 2 }])

    // Read-only Proxy invariants prevent mutating shared target
    expect(() => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying runtime Proxy trap rejects direct top-level mutation.
      ;(s1 as unknown as Record<string, unknown>).alpha = 99
    }).toThrow(TypeError)
    expect(Reflect.preventExtensions(s1)).toBe(false)
    expect(store.getState().alpha).toBe(2)
  })

  it('skips no-op partial writes and handles Symbol and __proto__ keys without double-reading getters', () => {
    const sym = Symbol('custom')
    const store = createFieldKeyedStore<Record<string | symbol, unknown>>()(() => ({
      a: 1,
      [sym]: 'init'
    }))
    let notifications = 0
    store.subscribe(() => {
      notifications += 1
    })

    store.setState({ a: 1 })
    expect(notifications).toBe(0)

    let getterReads = 0
    const patch = Object.defineProperty(Object.create(null), '__proto__', {
      enumerable: true,
      get() {
        getterReads += 1
        return 'proto-data'
      }
    })
    patch[sym] = 'updated'
    store.setState(patch)

    expect(getterReads).toBe(1)
    expect(notifications).toBe(1)
    expect(Object.getPrototypeOf(store.getState())).toBe(Object.prototype)
    expect(store.getState()['__proto__']).toBe('proto-data')
    expect(store.getState()[sym]).toBe('updated')
    expect(Reflect.ownKeys(store.getState())).toContain(sym)
  })

  it('supports replace=true with saved snapshots, plain objects, and key omission', () => {
    const store = makeDemoStore()
    const initial = store.getInitialState()
    store.setState({ alpha: 42, extra: 'dynamic' })
    expect(store.getState().alpha).toBe(42)
    expect(store.getState().extra).toBe('dynamic')

    // Fast-path restore of saved own snapshot preserves exact reference identity
    store.setState(initial, true)
    expect(store.getState()).toBe(initial)
    expect(store.getState().alpha).toBe(1)
    expect(Object.hasOwn(store.getState(), 'extra')).toBe(false)

    // Plain object replace omitting an initial key marks it missing
    const { optional: _omitted, ...withoutOptional } = { ...initial }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying replace=true key omission semantics.
    store.setState(withoutOptional as DemoState, true)
    expect(Object.hasOwn(store.getState(), 'optional')).toBe(false)
    expect('optional' in store.getState()).toBe(false)
    expect(Object.keys(store.getState())).not.toContain('optional')

    // Re-adding omitted key restores presence
    store.setState({ optional: 77 })
    expect(Object.hasOwn(store.getState(), 'optional')).toBe(true)
    expect(store.getState().optional).toBe(77)
  })

  it('updates React hooks accurately across conditional branches, StrictMode remount, useShallow, dynamic keys, and identity/ownKeys selectors', () => {
    const store = makeDemoStore()

    // Conditional branch selector switches from beta -> alpha when flag flips
    const branchHook = renderHook(() => store((s) => (s.flag ? `a:${s.alpha}` : `b:${s.beta}`)), {
      wrapper: StrictMode
    })
    expect(branchHook.result.current).toBe('b:a')

    act(() => store.setState({ beta: 'b' }))
    expect(branchHook.result.current).toBe('b:b')

    act(() => store.setState({ flag: true }))
    expect(branchHook.result.current).toBe('a:1')

    act(() => store.setState({ alpha: 9 }))
    expect(branchHook.result.current).toBe('a:9')

    // useShallow selector tracks its underlying fields
    const shallowHook = renderHook(
      () => store(useShallow((s) => ({ alpha: s.alpha, beta: s.beta }))),
      { wrapper: StrictMode }
    )
    expect(shallowHook.result.current).toEqual({ alpha: 9, beta: 'b' })
    act(() => store.setState({ beta: 'c' }))
    expect(shallowHook.result.current).toEqual({ alpha: 9, beta: 'c' })

    // Dynamic key absent at mount wakes up once added later
    const dynamicHook = renderHook(() => store((s) => s.extra))
    expect(dynamicHook.result.current).toBeUndefined()
    act(() => store.setState({ extra: 'arrived' }))
    expect(dynamicHook.result.current).toBe('arrived')

    // Identity selector and Object.keys selector fall back to wildcard reactivity
    const identityHook = renderHook(() => store())
    const keysHook = renderHook(() => store((s) => Object.keys(s).length))
    act(() => store.setState({ alpha: 10 }))
    expect(identityHook.result.current.alpha).toBe(10)
    expect(keysHook.result.current).toBe(7)

    branchHook.unmount()
    shallowHook.unmount()
    dynamicHook.unmount()
    identityHook.unmount()
    keysHook.unmount()
  })

  it('tracks both wildcard subscribe and React hook listeners in store listener census', () => {
    const store = createFieldKeyedStore<{ count: number }>()((_set, _get, api) => {
      installStoreListenerCensus(api)
      return { count: 0 }
    })
    expect(readStoreListenerCount()).toBe(0)

    const unsub = store.subscribe(() => undefined)
    expect(readStoreListenerCount()).toBe(1)

    const hook = renderHook(() => store((s) => s.count))
    expect(readStoreListenerCount()).toBe(2)

    hook.unmount()
    expect(readStoreListenerCount()).toBe(1)

    unsub()
    expect(readStoreListenerCount()).toBe(0)
  })
})
