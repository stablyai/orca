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

it.each([0, 30])('Back stays in New after install with %i higher-ranked themes', async (count) => {
  const looks = numbered('look', count)
  const { install } = renderPluginsPage({
    listings: [
      ...looks.map((name) => makeListing(name, 'themes')),
      ...['new-a', 'new-b', 'new-c'].map((name) =>
        makeListing(name, 'panels', '2026-12-01T00:00:00Z')
      )
    ],
    counts: {
      ...Object.fromEntries(looks.map((name) => [`acme.${name}`, 900])),
      'acme.new-a': 30,
      'acme.new-b': 20,
      'acme.new-c': 10
    }
  })
  await screen.findByRole('button', { name: 'See all: New this week' })
  const row = screen
    .getAllByText('new-b', { selector: '[data-plugin-row-name]' })
    .find((name) => name.closest('[data-plugin-group="newest"]'))!
  row.focus()
  fireEvent.click(row)
  await act(async () => install('new-b'))

  fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })

  expect(rowNamesIn('browse').includes('new-b')).toBe(count === 0)
  expect(document.activeElement?.closest('[data-plugin-group="newest"]')).toBeTruthy()
  expect(document.activeElement?.textContent).toBe('new-c')
})

it('Popular’s See all lists what the chart ranks, in its order, and keeps one installed from there', async () => {
  const tools = numbered('tool', 13)
  const { install } = renderPluginsPage({
    listings: [
      makeListing('look', 'themes'),
      makeListing('mandarin', 'language-packs'),
      makeListing('owned', 'panels'),
      makeListing('uncounted', 'panels'),
      // Why reversed: equal counts must keep the chart's order, not the catalog's.
      ...tools.toReversed().map((name) => makeListing(name, 'panels'))
    ],
    counts: {
      'acme.look': 900,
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
