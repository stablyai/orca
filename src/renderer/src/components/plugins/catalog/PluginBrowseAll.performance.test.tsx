// @vitest-environment happy-dom
// Perf contract (#70994, All plugins paging): each page step re-rendered the manager and every card
// already on the page, so scrolling a long catalog did work that grew with the rows shown so far.
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { usePluginArtPalettes } from '../state/use-plugin-art-palettes'

// Each card reads its art once per render.
const cardRenders = vi.hoisted((): { keys: string[] } => ({ keys: [] }))

vi.mock('../state/use-plugin-art-palettes', async (importOriginal) => {
  const actual = await importOriginal<{ usePluginArtPalettes: typeof usePluginArtPalettes }>()
  return {
    ...actual,
    usePluginArtPalettes: (...args: Parameters<typeof actual.usePluginArtPalettes>) => {
      cardRenders.keys.push(args[0])
      return actual.usePluginArtPalettes(...args)
    }
  }
})

import { makeListing, renderPluginsPage, rowNamesIn } from './plugin-browse.test-fixture'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('renders only the new rows on a page step', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T12:00:00Z') })
  const names = Array.from({ length: 100 }, (_, index) => `tool-${String(index).padStart(3, '0')}`)
  renderPluginsPage({ listings: names.map((name) => makeListing(name, 'panels')), counts: {} })
  await screen.findByRole('button', { name: /^Show more/ })
  expect(rowNamesIn('browse')).toHaveLength(30)

  for (const [start, end] of [
    [30, 60],
    [60, 90]
  ]) {
    cardRenders.keys = []
    fireEvent.click(screen.getByRole('button', { name: /^Show more/ }))

    expect(rowNamesIn('browse')).toEqual(names.slice(0, end))
    expect(cardRenders.keys).toEqual(names.slice(start, end).map((name) => `acme.${name}`))
  }
})
