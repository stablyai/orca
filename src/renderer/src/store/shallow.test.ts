import { describe, expect, it } from 'vitest'
import { shallow as zustandShallow } from 'zustand/vanilla/shallow'
import { shallow } from './shallow'
import { useAppStore } from './index'

describe('fast shallow equality parity with zustand/vanilla/shallow', () => {
  const cases: readonly [string, unknown, unknown][] = [
    ['same primitive', 1, 1],
    ['NaN', Number.NaN, Number.NaN],
    ['+0 vs -0', +0, -0],
    ['null vs object', null, {}],
    ['plain equal', { a: 1, b: 'x', c: undefined }, { a: 1, b: 'x', c: undefined }],
    ['plain missing undefined key', { a: 1, b: undefined }, { a: 1 }],
    ['plain extra key on right', { a: 1 }, { a: 1, b: 2 }],
    ['plain different value', { a: 1, b: 2 }, { a: 1, b: 3 }],
    [
      'null-proto equal',
      Object.assign(Object.create(null), { a: 1 }),
      Object.assign(Object.create(null), { a: 1 })
    ],
    ['null-proto vs Object.prototype', Object.assign(Object.create(null), { a: 1 }), { a: 1 }],
    ['array equal', [1, 'a', null], [1, 'a', null]],
    ['array diff length', [1, 2], [1, 2, 3]],
    ['array diff element', [1, 2], [1, 3]],
    ['array with NaN', [Number.NaN], [Number.NaN]],
    ['array vs object', [1], { 0: 1 }],
    [
      'Map equal',
      new Map([
        ['a', 1],
        ['b', 2]
      ]),
      new Map([
        ['b', 2],
        ['a', 1]
      ])
    ],
    ['Map diff value', new Map([['a', 1]]), new Map([['a', 2]])],
    [
      'Map diff size',
      new Map([['a', 1]]),
      new Map([
        ['a', 1],
        ['b', undefined]
      ])
    ],
    ['Set equal', new Set([1, 2]), new Set([2, 1])],
    ['Set diff', new Set([1, 2]), new Set([1, 3])],
    ['Set diff size', new Set([1]), new Set([1, 2])],
    ['custom iterable fallback', new URLSearchParams('a=1&b=2'), new URLSearchParams('a=1&b=2')],
    ['custom iterable diff', new URLSearchParams('a=1&b=2'), new URLSearchParams('a=1&b=3')]
  ]

  for (const [label, left, right] of cases) {
    it(`matches zustandShallow for ${label}`, () => {
      expect(shallow(left, right)).toBe(zustandShallow(left, right))
    })
  }
})

describe('withStatusTransaction no-op partial write guard', () => {
  it('skips state cloning and listener broadcast for no-op partial writes', () => {
    const before = useAppStore.getState()
    let calls = 0
    const unsub = useAppStore.subscribe(() => {
      calls += 1
    })
    try {
      useAppStore.setState({})
      useAppStore.setState({ sortEpoch: before.sortEpoch })
      useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch }))
      expect(calls).toBe(0)
      expect(useAppStore.getState()).toBe(before)

      useAppStore.setState({ sortEpoch: before.sortEpoch + 1 })
      expect(calls).toBe(1)
      expect(useAppStore.getState().sortEpoch).toBe(before.sortEpoch + 1)
    } finally {
      unsub()
      useAppStore.setState({ sortEpoch: before.sortEpoch })
    }
  })
})
