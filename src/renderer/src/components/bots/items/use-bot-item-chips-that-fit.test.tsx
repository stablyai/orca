// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { botItemLinkRows } from '../../../../../shared/bots/items/bot-item-link-rows'
import { useChipsThatFit } from './use-bot-item-chips-that-fit'

afterEach(cleanup)

function list(height: number, chips: number): { current: HTMLUListElement } {
  const root = document.createElement('ul')
  Object.defineProperty(root, 'clientHeight', { get: () => height })
  for (let index = 0; index < chips; index++) {
    const chip = document.createElement('li')
    Object.defineProperty(chip, 'offsetTop', { value: index * 24 })
    Object.defineProperty(chip, 'offsetHeight', { value: 24 })
    root.append(chip)
  }
  return { current: root }
}

const rows = (...names: string[]) =>
  botItemLinkRows(names.map((name) => ({ kind: 'url', ref: `https://example.com/${name}` })))

it('reports no count for a collapsed list or for chips it has not measured yet', () => {
  const collapsed = renderHook(() => useChipsThatFit(list(0, 3), rows('a', 'b', 'c')))
  expect(collapsed.result.current).toBeNull()

  const seen: (number | null)[] = []
  const tall = list(48, 3)
  const { rerender } = renderHook(
    ({ chips }) => {
      const shown = useChipsThatFit(tall, chips)
      seen.push(shown)
      return shown
    },
    { initialProps: { chips: rows('a', 'b', 'c') } }
  )
  expect(seen.at(-1)).toBe(2)
  seen.length = 0
  rerender({ chips: rows('x', 'y', 'z') })
  // The other chips' count never reaches a render of these.
  expect(seen).toEqual([null, 2])
})
