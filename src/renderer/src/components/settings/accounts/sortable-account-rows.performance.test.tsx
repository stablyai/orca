// @vitest-environment happy-dom
// PR #53955 rebuilt every row’s ID suffix when presentation refreshes published a new sortable order.
import type { SortableContext } from '@dnd-kit/sortable'
import { cleanup, render } from '@testing-library/react'
import { useEffect, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SortableAccountRows } from './sortable-account-rows'

type SortableProps = ComponentProps<typeof SortableContext>
const publishedOrders = vi.hoisted((): SortableProps['items'][] => [])

vi.mock(import('@dnd-kit/sortable'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    SortableContext: function ObservedSortableContext(props: SortableProps) {
      const { items } = props
      useEffect(() => {
        publishedOrders.push(items)
      }, [items])
      return <actual.SortableContext {...props} />
    }
  }
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  cleanup()
  publishedOrders.length = 0
  vi.useRealTimers()
})

function rows(ids: readonly string[], usage = 0): React.JSX.Element {
  return (
    <SortableAccountRows
      accounts={ids.map((id) => ({ id, usage }))}
      renderAccount={(account) => <output>{account.usage}</output>}
      reorder={{ label: (account) => account.id, move: () => {} }}
      t={(_key, fallback) => fallback}
    />
  )
}

it.each([100, 1_000])('publishes one ID array across usage refreshes of %i accounts', (count) => {
  const ids = Array.from({ length: count }, (_, index) => `account-${index}`)
  const view = render(rows(ids))

  view.rerender(rows(ids, 10))
  view.rerender(rows(ids, 20))

  expect(view.container.querySelector('output')?.value).toBe('20')
  expect(publishedOrders).toHaveLength(1)
})

it('publishes the new ID array on a reorder, addition, and removal', () => {
  const view = render(rows(['a', 'b']))

  view.rerender(rows(['b', 'a']))
  view.rerender(rows(['b', 'c', 'a']))
  view.rerender(rows(['c', 'a']))

  expect(publishedOrders).toEqual([
    ['a', 'b'],
    ['b', 'a'],
    ['b', 'c', 'a'],
    ['c', 'a']
  ])
})
