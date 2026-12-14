// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { createChunkedStore } from './create-chunked-store'
import { useAppStore } from './index'

type DemoState = {
  alpha: number
  beta: string
  optional?: number
  extra?: string
  arr: number[]
  incrementAlpha: () => void
}

function makeDemoStore(initialAlpha = 1) {
  return createChunkedStore<DemoState>()((set) => ({
    alpha: initialAlpha,
    beta: 'a',
    optional: 10,
    arr: [1, 2],
    incrementAlpha: () => set((s) => ({ alpha: s.alpha + 1 }))
  }))
}

describe('createChunkedStore invariants', () => {
  const initialAppState = useAppStore.getInitialState()

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
  })

  it('preserves immutable previous snapshots, Proxy read-only traps, and ECMAScript key/getter semantics', () => {
    let initReads = 0
    const initStore = createChunkedStore<{ value: number }>()(() => ({
      get value() {
        initReads += 1
        return initReads
      }
    }))
    expect(initReads).toBe(1)
    expect(initStore.getState().value).toBe(1)

    const sym = Symbol('custom')
    const store = createChunkedStore<Record<string | symbol, unknown>>()(() => ({
      a: 0,
      b: 1,
      [sym]: 'init'
    }))
    const s0 = store.getState()
    expect(Object.getPrototypeOf(s0)).toBe(Object.prototype)
    expect(Object.keys(s0)).toEqual(['a', 'b'])
    expect(() => {
      s0.a = 99
    }).toThrow(TypeError)
    expect(Reflect.preventExtensions(s0)).toBe(false)

    // Replacement key reordering notifies and updates Object.keys order
    let notifications = 0
    store.subscribe(() => {
      notifications += 1
    })
    store.setState({ b: 1, a: 0, [sym]: 'init' }, true)
    expect(notifications).toBe(1)
    expect(Object.keys(store.getState())).toEqual(['b', 'a'])

    // Integer index keys sort numerically ahead of non-index string keys
    store.setState({ '10': 10, '2': 2 })
    expect(Object.keys(store.getState())).toEqual(['2', '10', 'b', 'a'])

    // Getter-driven property deletion follows CopyDataProperties and preserves existing value
    const deletingPatch: Record<string, unknown> = {
      get a() {
        delete this.b
        return 99
      },
      b: 3
    }
    store.setState(deletingPatch)
    expect(store.getState().a).toBe(99)
    expect(store.getState().b).toBe(1)
    expect(s0.a).toBe(0)

    // Own __proto__ getter is read once without prototype pollution
    let protoReads = 0
    const protoPatch = Object.defineProperty(Object.create(null), '__proto__', {
      enumerable: true,
      get() {
        protoReads += 1
        return 'proto-data'
      }
    })
    protoPatch[sym] = 'updated'
    store.setState(protoPatch)
    expect(protoReads).toBe(1)
    expect(Object.getPrototypeOf(store.getState())).toBe(Object.prototype)
    expect(store.getState()['__proto__']).toBe('proto-data')
    expect(store.getState()[sym]).toBe('updated')
  })

  it('maintains React hook parity with stock Zustand across direct store switches, partial memoization, array getters, and standalone re-entrant replace getters', () => {
    const first = makeDemoStore(1)
    const second = makeDemoStore(70)
    const stock = create<DemoState>(() => ({
      alpha: 500,
      beta: 'z',
      arr: [],
      incrementAlpha: () => undefined
    }))

    // Direct bound-store switching between createChunkedStore and stock Zustand never violates hook order
    const initialStore: UseBoundStore<StoreApi<DemoState>> = first
    const switched = renderHook(
      ({ useStore }: { useStore: UseBoundStore<StoreApi<DemoState>> }) => useStore((s) => s.alpha),
      { initialProps: { useStore: initialStore } }
    )
    expect(switched.result.current).toBe(1)
    switched.rerender({ useStore: stock })
    expect(switched.result.current).toBe(500)
    switched.rerender({ useStore: second })
    expect(switched.result.current).toBe(70)
    act(() => second.setState({ alpha: 80 }))
    expect(switched.result.current).toBe(80)
    switched.unmount()

    // Partially memoized selector (reads one field + WeakMap-cached second field) stays reactive
    const memo = new WeakMap<DemoState, number>()
    const readAlpha = (s: DemoState): number => {
      if (!memo.has(s)) {
        memo.set(s, s.alpha)
      }
      return memo.get(s)!
    }
    const partialMemo = renderHook(() => first((s) => `${s.beta}:${readAlpha(s)}`))
    expect(partialMemo.result.current).toBe('a:1')
    act(() => first.setState({ alpha: 42 }))
    expect(partialMemo.result.current).toBe('a:42')
    partialMemo.unmount()

    // Selecting an array with a throwing index getter never triggers the getter
    const arrWithThrowingGetter: number[] = []
    Object.defineProperty(arrWithThrowingGetter, '0', {
      enumerable: true,
      get() {
        throw new Error('unexpected array getter read')
      }
    })
    first.setState({ arr: arrWithThrowingGetter })
    const arrHook = renderHook(() => first((s) => s.arr))
    expect(arrHook.result.current).toBe(arrWithThrowingGetter)
    arrHook.unmount()

    // Standalone re-entrant replacement getter stays consistent between store and React
    const standalone = createChunkedStore<{ a: number; b: number }>()(() => ({ a: 0, b: 0 }))
    const bHook = renderHook(() => standalone((s) => s.b))
    expect(bHook.result.current).toBe(0)
    act(() => {
      standalone.setState(
        {
          get a() {
            standalone.setState({ b: 1 })
            return 1
          },
          b: 0
        },
        true
      )
    })
    expect(standalone.getState().b).toBe(0)
    expect(bHook.result.current).toBe(0)
    bHook.unmount()
  })

  it('delivers live state to later subscribe listeners on re-entrant writes and supports replace=true key omission', () => {
    const store = makeDemoStore()
    const initial = store.getInitialState()
    store.setState({ alpha: 42, extra: 'dynamic' })
    store.setState(initial, true)
    expect(store.getState()).toBe(initial)
    expect(Object.hasOwn(store.getState(), 'extra')).toBe(false)

    const { optional: _omitted, ...withoutOptional } = { ...initial }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying replace=true key omission semantics.
    store.setState(withoutOptional as DemoState, true)
    expect(Object.hasOwn(store.getState(), 'optional')).toBe(false)
    store.setState({ optional: 77 })
    expect(Object.keys(store.getState()).at(-1)).toBe('optional')

    const observed: number[] = []
    const unsub1 = store.subscribe((s) => {
      if (s.alpha === 5) {
        store.setState({ alpha: 6 })
      }
    })
    const unsub2 = store.subscribe((s) => {
      observed.push(s.alpha)
    })
    store.setState({ alpha: 5 })
    expect(observed).toEqual([6, 6])
    unsub1()
    unsub2()
  })
})
