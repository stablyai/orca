import { describe, expect, it } from 'vitest'
import { shallow as zustandShallow } from 'zustand/vanilla/shallow'
import { shallow } from './shallow'
import { useAppStore } from './index'
import { mergeEditorBufferRouteState } from './slices/editor/buffers/editor-buffer-identity-cache'

const makeCustomIterable = (n: number) => ({
  *[Symbol.iterator]() {
    yield n
  }
})

class CustomEntriesArray extends Array<number> {
  override *entries(): ArrayIterator<[number, number]> {
    yield [0, this.length * 10]
  }
}

describe('fast shallow equality parity with zustand/vanilla/shallow', () => {
  const hiddenX = Object.defineProperty({ y: 2 }, 'x', { value: 1, enumerable: false })
  const cases: readonly [string, unknown, unknown][] = [
    ['same primitive', 1, 1],
    ['NaN', Number.NaN, Number.NaN],
    ['+0 vs -0', +0, -0],
    ['null vs object', null, {}],
    ['plain equal', { a: 1, b: 'x', c: undefined }, { a: 1, b: 'x', c: undefined }],
    ['plain missing undefined key', { a: 1, b: undefined }, { a: 1 }],
    ['plain extra key on right', { a: 1 }, { a: 1, b: 2 }],
    ['plain different value', { a: 1, b: 2 }, { a: 1, b: 3 }],
    ['plain non-enumerable key on right', { x: 1 }, hiddenX],
    ['plain non-enumerable key on left', hiddenX, { x: 1 }],
    [
      'null-proto equal',
      Object.assign(Object.create(null), { a: 1 }),
      Object.assign(Object.create(null), { a: 1 })
    ],
    ['null-proto vs Object.prototype', Object.assign(Object.create(null), { a: 1 }), { a: 1 }],
    ['plain custom iterable equal', makeCustomIterable(1), makeCustomIterable(1)],
    ['plain custom iterable diff', makeCustomIterable(1), makeCustomIterable(2)],
    ['array equal', [1, 'a', null], [1, 'a', null]],
    ['array diff length', [1, 2], [1, 2, 3]],
    ['array diff element', [1, 2], [1, 3]],
    ['array with NaN', [Number.NaN], [Number.NaN]],
    ['array vs object', [1], { 0: 1 }],
    [
      'array subclass custom entries equal',
      new CustomEntriesArray(1, 2),
      new CustomEntriesArray(3, 4)
    ],
    ['array subclass custom entries diff', new CustomEntriesArray(1), new CustomEntriesArray(1, 2)],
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

  it('evaluates getter properties on changed partials exactly once and commits symbol keys', () => {
    const before = useAppStore.getState()
    const sym = Symbol('partial-symbol-key')
    let reads = 0
    const getterPartial = {
      get sortEpoch() {
        reads += 1
        return before.sortEpoch + reads
      }
    }
    try {
      useAppStore.setState(getterPartial)
      expect(reads).toBe(1)
      expect(useAppStore.getState().sortEpoch).toBe(before.sortEpoch + 1)

      const symPatch: Partial<typeof before> = Object.assign(
        { sortEpoch: useAppStore.getState().sortEpoch },
        { [sym]: 'committed' }
      )
      useAppStore.setState(symPatch)
      expect(Reflect.get(useAppStore.getState(), sym)).toBe('committed')
    } finally {
      const reset = { ...useAppStore.getState(), sortEpoch: before.sortEpoch }
      Reflect.deleteProperty(reset, sym)
      useAppStore.setState(reset, true)
    }
  })
})

describe('mergeEditorBufferRouteState enumerability', () => {
  it('ignores non-enumerable overrides matching object spread semantics', () => {
    const base = {
      repos: [],
      worktreesByRepo: { r1: [] },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [],
      projectGroups: [],
      restoredRuntimeHostIdByWorkspaceSessionKey: {},
      runtimeEnvironmentCatalogHydrated: true,
      removedRuntimeEnvironmentIds: new Set<string>(),
      runtimeEnvironments: [],
      settings: null,
      editorBufferIdentityRevision: 1
    }
    const patch = Object.defineProperty({}, 'worktreesByRepo', {
      value: {},
      enumerable: false
    })
    const merged = mergeEditorBufferRouteState(base, patch)
    expect(merged.worktreesByRepo).toBe(base.worktreesByRepo)
  })
})
