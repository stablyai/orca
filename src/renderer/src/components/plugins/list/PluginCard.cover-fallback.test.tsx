// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PluginPageHero } from '../page/PluginPageHero'
import { PluginCard } from './PluginCard'
import { pluginListEntryFromListing } from './plugin-list-entries'

const COVER = {
  url: `orca-plugin-image://sha/${'a'.repeat(64)}`,
  alt: 'Cover',
  width: 800,
  height: 500
}
const ENTRY = pluginListEntryFromListing({
  marketplaceSourceId: 'community',
  marketplaceName: 'Example Catalog',
  marketplaceOwner: 'example',
  marketplaceCommit: 'c'.repeat(40),
  pluginKey: 'acme.cover',
  source: { kind: 'git', url: 'https://example.invalid/catalog.git', ref: 'main' },
  description: 'Draws a cover.',
  categories: [],
  official: false,
  bundled: false,
  images: { cover: COVER }
})
const PALETTES = [{ background: '#000', foreground: '#fff', accent: '#f00', muted: '#888' }]

afterEach(() => {
  cleanup()
})

describe('plugin cover that fails to load', () => {
  it.each([
    [
      'card',
      () => <PluginCard entry={ENTRY} palettes={PALETTES} action={null} onOpen={() => {}} />
    ],
    [
      'page hero',
      () => <PluginPageHero entry={ENTRY} images={{ cover: COVER }} palettes={PALETTES} />
    ]
  ])('falls back to the drawn art on the %s', (_where, element) => {
    const { container } = render(element())
    const cover = container.querySelector(`img[src="${COVER.url}"]`)
    expect(cover).not.toBeNull()

    fireEvent.error(cover!)

    expect(container.querySelector(`img[src="${COVER.url}"]`)).toBeNull()
    expect(container.querySelector('[aria-hidden="true"][data-fill]')).not.toBeNull()
  })
})
