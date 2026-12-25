// @vitest-environment happy-dom
// Perf contract (#70994, All plugins paging): each page step re-rendered the manager and every card
// already on the page, so scrolling a long catalog did work that grew with the rows shown so far.
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import * as art from '../state/use-plugin-art-palettes'
import { makeListing, renderPluginsPage, rowNamesIn } from './plugin-browse.test-fixture'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('renders only the new rows on a page step', async () => {
  const renders = vi.spyOn(art, 'usePluginArtPalettes')
  const names = Array.from({ length: 60 }, (_, index) => `tool-${String(index).padStart(3, '0')}`)
  renderPluginsPage({ listings: names.map((name) => makeListing(name, 'panels')), counts: {} })
  const more = await screen.findByRole('button', { name: /^Show more/ })
  expect(rowNamesIn('browse')).toHaveLength(30)
  renders.mockClear()
  fireEvent.click(more)

  expect(rowNamesIn('browse')).toHaveLength(60)
  expect(renders.mock.calls.map(([key]) => key)).toEqual(
    names.slice(30, 60).map((name) => `acme.${name}`)
  )
})
