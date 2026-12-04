import { expect, it } from 'vitest'
import {
  PLUGIN_CATALOG_FILENAME,
  PLUGIN_CATALOG_VERSION
} from '../../../shared/plugins/catalog/plugin-catalog'
import { parsePluginMarketplaceIndex } from './plugin-marketplace-fetch'

it('reads an orca-catalog.json saved with a UTF-8 BOM', () => {
  const catalog = {
    catalogVersion: PLUGIN_CATALOG_VERSION,
    name: 'Acme',
    owner: 'acme',
    plugins: []
  }
  const bytes = Buffer.from(`\uFEFF${JSON.stringify(catalog)}`)
  expect(parsePluginMarketplaceIndex(PLUGIN_CATALOG_FILENAME, bytes)).toEqual({
    name: 'Acme',
    owner: 'acme',
    plugins: []
  })
})
