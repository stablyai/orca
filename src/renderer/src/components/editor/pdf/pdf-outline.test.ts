import { describe, expect, it } from 'vitest'
import { findActivePdfOutlineId, readPdfOutline } from './pdf-outline'

type Source = Parameters<typeof readPdfOutline>[0]
type Node = Awaited<ReturnType<Source['getOutline']>>[number]

function bookmark(title: string, dest: Node['dest'] = null, items: Node[] = []): Node {
  return {
    title,
    dest,
    items,
    bold: false,
    italic: false,
    color: new Uint8ClampedArray(3),
    url: null,
    unsafeUrl: undefined,
    newWindow: undefined,
    count: undefined
  }
}

function source(outline: Node[], lookups: Partial<Source> = {}): Source {
  return {
    numPages: 5,
    getOutline: async () => outline,
    getDestination: async () => null,
    getPageIndex: async () => -1,
    ...lookups
  }
}

describe('PDF outline', () => {
  it('normalizes titles and resolves named, direct, and referenced pages within bounds', async () => {
    const pdf = source(
      [
        bookmark('  First\n\tsection\0 ', 'first'),
        bookmark('Second', [1]),
        bookmark('Third', [{ num: 42, gen: 0 }]),
        bookmark('Before the first page', [-1]),
        bookmark('After the last page', [5]),
        bookmark('Fractional page', [1.5])
      ],
      {
        getDestination: async (name) => (name === 'first' ? [0] : null),
        getPageIndex: async ({ num, gen }) => (num === 42 && gen === 0 ? 2 : -1)
      }
    )
    const items = await readPdfOutline(pdf, new AbortController().signal)

    expect(items.map(({ id, title, pageNumber }) => [id, title, pageNumber])).toEqual([
      ['0', 'First section', 1],
      ['1', 'Second', 2],
      ['2', 'Third', 3],
      ['3', 'Before the first page', undefined],
      ['4', 'After the last page', undefined],
      ['5', 'Fractional page', undefined]
    ])
  })

  it('retains unresolved and external parents with ordered children and limits cycles to 12 levels', async () => {
    const cycle = bookmark('Repeated', [0])
    cycle.items.push(cycle)
    const external = {
      ...bookmark('External', [1], [bookmark('Local child', [4])]),
      url: 'https://example.test/'
    }
    const items = await readPdfOutline(
      source([
        bookmark('Group', null, [bookmark('Start', [0]), bookmark('End', [3])]),
        external,
        cycle
      ]),
      new AbortController().signal
    )

    expect(
      items
        .slice(0, 2)
        .map(({ pageNumber, children }) => [
          pageNumber,
          children.map((child) => [child.id, child.title, child.pageNumber])
        ])
    ).toEqual([
      [
        undefined,
        [
          ['0.0', 'Start', 1],
          ['0.1', 'End', 4]
        ]
      ],
      [undefined, [['1.0', 'Local child', 5]]]
    ])
    const cycleIds: string[] = []
    for (let item = items.at(2); item; item = item.children.at(0)) {
      cycleIds.push(item.id)
    }
    expect(cycleIds).toHaveLength(12)
    expect(cycleIds.at(-1)).toBe('2.0.0.0.0.0.0.0.0.0.0.0')
  })

  it('isolates failed lookups and still resolves their children and siblings', async () => {
    const pdf = source(
      [
        bookmark('Broken parent', 'missing', [bookmark('Child', [0])]),
        bookmark('Broken reference', [{ num: 99, gen: 0 }]),
        bookmark('Final', [4])
      ],
      {
        getDestination: async () => {
          throw new Error('Unreadable destination')
        },
        getPageIndex: async () => {
          throw new Error('Unreadable reference')
        }
      }
    )
    const items = await readPdfOutline(pdf, new AbortController().signal)

    expect(items.map((item) => [item.pageNumber, item.children[0]?.pageNumber])).toEqual([
      [undefined, 1],
      [undefined, undefined],
      [5, undefined]
    ])
  })

  it('rejects a stale outline if the signal aborts during a destination lookup', async () => {
    const controller = new AbortController()
    const { promise, resolve } = Promise.withResolvers<unknown[]>()
    const pdf = source([bookmark('Delayed', 'named')], { getDestination: () => promise })
    const extraction = readPdfOutline(pdf, controller.signal)
    await Promise.resolve()
    controller.abort()
    resolve([0])

    await expect(extraction).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('selects the last entry on the greatest page at or before the current page', async () => {
    const items = await readPdfOutline(
      source([
        bookmark('Later', [3]),
        bookmark('Earlier parent', [1], [bookmark('Earlier child', [1])]),
        bookmark('Late in outline order', [2]),
        bookmark('Unresolved')
      ]),
      new AbortController().signal
    )

    expect([1, 2, 3, 4, 5].map((page) => findActivePdfOutlineId(items, page))).toEqual([
      null,
      '1.0',
      '2',
      '0',
      '0'
    ])
  })
})
