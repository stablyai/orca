import { describe, expect, it } from 'vitest'
import { bestServerCopies, sameServerCopy, type ServerCopy } from './server-copy'

type Entry = ServerCopy & { name: string; rank: number }

const orders = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, at) =>
        orders(items.filter((_, other) => other !== at)).map((rest) => [item, ...rest])
      )

const shownInEveryOrder = (entries: readonly Entry[]): string[][] =>
  orders(entries).map((order) =>
    bestServerCopies(
      order,
      (entry) => entry,
      (a, b) => a.rank > b.rank
    )
      .map((entry) => entry.name)
      .sort()
  )

const entry = (name: string, runtimeId?: string, rank = 0): Entry => ({
  name,
  installationId: 'store',
  ...(runtimeId === undefined ? {} : { runtimeId }),
  rank
})

describe('sameServerCopy', () => {
  it('is one machine only for one installation not naming two processes', () => {
    expect(sameServerCopy(entry('a', 'rt-1'), entry('b', 'rt-1'))).toBe(true)
    expect(sameServerCopy(entry('a', 'rt-1'), entry('b', 'rt-2'))).toBe(false)
    expect(sameServerCopy(entry('a', 'rt-1'), entry('b'))).toBe(true)
    expect(sameServerCopy(entry('a', 'rt-1'), entry('b', ''))).toBe(true)
    expect(sameServerCopy({ runtimeId: 'rt-1' }, { runtimeId: 'rt-1' })).toBe(false)
  })
})

describe('bestServerCopies', () => {
  it('lists one process once and two processes apart, in every order', () => {
    for (const shown of shownInEveryOrder([entry('a', 'rt-1'), entry('b', 'rt-1', 1)])) {
      expect(shown).toEqual(['b'])
    }
    for (const shown of shownInEveryOrder([entry('a', 'rt-1'), entry('b', 'rt-2')])) {
      expect(shown).toEqual(['a', 'b'])
    }
  })

  it('lets an unknown process compete with one copy and never hide one of two', () => {
    for (const shown of shownInEveryOrder([entry('u', undefined, 1), entry('a', 'rt-1')])) {
      expect(shown).toEqual(['u'])
    }
    for (const shown of shownInEveryOrder([entry('u'), entry('a', 'rt-1')])) {
      expect(shown).toEqual(['a'])
    }
    // An empty process is no process.
    for (const shown of shownInEveryOrder([
      entry('u', ''),
      entry('a', 'rt-1'),
      entry('b', 'rt-2')
    ])) {
      expect(shown).toEqual(['a', 'b'])
    }
    for (const shown of shownInEveryOrder([
      entry('u', undefined, 5),
      entry('a', 'rt-1'),
      entry('b', 'rt-2')
    ])) {
      expect(shown).toEqual(['a', 'b'])
    }
  })

  it('keeps entries without an installation and the input order', () => {
    const loose: Entry = { name: 'loose', rank: 0 }
    const shown = bestServerCopies(
      [entry('b', 'rt-2'), loose, entry('a', 'rt-1'), { ...loose, name: 'loose-2' }],
      (each) => each,
      (a, b) => a.rank > b.rank
    )
    expect(shown.map((each) => each.name)).toEqual(['b', 'loose', 'a', 'loose-2'])
  })
})
