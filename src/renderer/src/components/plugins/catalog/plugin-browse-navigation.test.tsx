// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  makeInstalled,
  makeListing,
  renderPluginsPage,
  rowNamesIn
} from './plugin-browse.test-fixture'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T12:00:00Z') })
  // happy-dom has no layout, so every element would count as hidden.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue(
    Object.assign([new DOMRect()], { item: () => null })
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const numbered = (prefix: string, length: number): string[] =>
  Array.from({ length }, (_, index) => `${prefix}-${String(index).padStart(2, '0')}`)

function openRow(group: string, name: string): void {
  const row = [
    ...document.querySelectorAll<HTMLButtonElement>(
      `[data-plugin-group="${group}"] [data-plugin-row-name]`
    )
  ].find((button) => button.textContent === name)!
  row.focus()
  fireEvent.click(row)
}

const goBack = (): void => void fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })

const focused = (): [string | undefined, string | null | undefined] => [
  document.activeElement?.closest<HTMLElement>('[data-plugin-group]')?.dataset.pluginGroup,
  document.activeElement?.textContent
]

it('Back moves to the next highlight when an install dropped this one and its row is not loaded', async () => {
  const added = '2026-12-01T00:00:00Z'
  const { install } = renderPluginsPage({
    listings: [
      ...numbered('tool', 40).map((name) => makeListing(name, 'panels')),
      ...['new-a', 'new-b', 'new-c'].map((name) => makeListing(name, 'panels', added))
    ],
    counts: {}
  })
  await screen.findByRole('button', { name: /^Show more/ })
  const rows = rowNamesIn('newest')
  expect([...rows].sort()).toEqual(['new-a', 'new-b', 'new-c'])
  openRow('newest', rows[1])
  await act(async () => install(rows[1]))

  goBack()

  expect(rowNamesIn('newest')).toEqual([rows[0], rows[2]])
  expect(rowNamesIn('browse')).toHaveLength(30)
  expect(focused()).toEqual(['newest', rows[2]])
})

it('Popular’s See all lists what the chart ranks, in its order, and keeps one installed from there', async () => {
  const tools = numbered('tool', 14)
  const looks = numbered('look', 31)
  const { install } = renderPluginsPage({
    listings: [
      ...looks.map((name) => makeListing(name, 'themes')),
      makeListing('mandarin', 'language-packs'),
      makeListing('owned', 'panels'),
      makeListing('uncounted', 'panels'),
      // Why reversed: equal counts must keep the chart's order, not the catalog's.
      ...tools.toReversed().map((name) => makeListing(name, 'panels'))
    ],
    counts: {
      ...Object.fromEntries(looks.map((name) => [`acme.${name}`, 900])),
      'acme.mandarin': 800,
      'acme.owned': 700,
      ...Object.fromEntries(tools.map((name) => [`acme.${name}`, 5]))
    },
    installed: [makeInstalled('owned')]
  })
  fireEvent.click(await screen.findByRole('button', { name: 'See all: Popular' }))

  expect(rowNamesIn('browse')).toEqual(tools)

  await act(async () => install('tool-03'))

  expect(rowNamesIn('browse')).toEqual(tools)
})
