import { expect, it } from 'vitest'
import {
  PLUGIN_CATALOG_FILENAME,
  PLUGIN_CATALOG_VERSION
} from '../../../shared/plugins/catalog/plugin-catalog'
import { parsePluginGitSingleRefCommit } from '../installation/plugin-git-ref-resolution'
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

it('parses ls-remote commits for branches, peeled tags, full refs, and rejects ambiguity', () => {
  const branchSha = 'a'.repeat(40)
  const tagObjectSha = 'b'.repeat(40)
  const peeledSha = 'c'.repeat(40)

  expect(parsePluginGitSingleRefCommit(`${branchSha}\trefs/heads/main\n`, 'main')).toBe(branchSha)
  expect(
    parsePluginGitSingleRefCommit(
      `${tagObjectSha}\trefs/tags/v1.0.0\n${peeledSha}\trefs/tags/v1.0.0^{}\n`,
      'v1.0.0'
    )
  ).toBe(peeledSha)
  expect(
    parsePluginGitSingleRefCommit(
      `${tagObjectSha}\trefs/tags/v1.0.0\n${peeledSha}\trefs/tags/v1.0.0^{}\n`,
      'refs/tags/v1.0.0'
    )
  ).toBe(peeledSha)
  expect(
    parsePluginGitSingleRefCommit(`${branchSha}\trefs/heads/v1\n${peeledSha}\trefs/tags/v1\n`, 'v1')
  ).toBeNull()
  expect(parsePluginGitSingleRefCommit(`${branchSha}\tHEAD\n`, '')).toBe(branchSha)
})
