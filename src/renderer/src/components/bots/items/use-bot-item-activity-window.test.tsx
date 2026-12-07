// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE,
  useBotItemActivityWindow,
  type BotItemActivityWindowRow
} from './use-bot-item-activity-window'

let created = 0
let observed: Element[] = []
let unobserved: Element[] = []
let disconnected = 0

class FakeIntersectionObserver {
  constructor() {
    created += 1
  }
  observe(element: Element): void {
    observed.push(element)
  }
  unobserve(element: Element): void {
    unobserved.push(element)
  }
  disconnect(): void {
    disconnected += 1
  }
}

afterEach(() => {
  cleanup()
  created = 0
  observed = []
  unobserved = []
  disconnected = 0
  vi.unstubAllGlobals()
})

function WindowList({ rows }: { rows: readonly BotItemActivityWindowRow[] }): React.JSX.Element {
  const { listRef } = useBotItemActivityWindow(rows)
  return (
    <div style={{ overflowY: 'auto', height: 300 }}>
      <div ref={listRef}>
        {rows.map((row) => (
          <div key={row.key} {...{ [BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE]: row.key }} />
        ))}
      </div>
    </div>
  )
}

const makeRows = (count: number): BotItemActivityWindowRow[] =>
  Array.from({ length: count }, (_, index) => ({
    key: `e${index + 1}`,
    estimate: 100,
    keep: false
  }))

it('observes newly appended slots incrementally without recreating the IntersectionObserver', () => {
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

  // 10 rows * 100px = 1000px > TAIL_HEIGHT (720px), so windowing is active.
  const { rerender } = render(<WindowList rows={makeRows(10)} />)
  expect(created).toBe(1)
  expect(disconnected).toBe(0)
  expect(observed).toHaveLength(10)

  observed = []
  rerender(<WindowList rows={makeRows(11)} />)
  expect(created).toBe(1)
  expect(disconnected).toBe(0)
  expect(observed.map((el) => el.getAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE))).toEqual(['e11'])

  // Removing a slot unobserves only that slot without tearing down the observer.
  unobserved = []
  rerender(<WindowList rows={makeRows(10)} />)
  expect(created).toBe(1)
  expect(disconnected).toBe(0)
  expect(unobserved.map((el) => el.getAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE))).toEqual(['e11'])
})
