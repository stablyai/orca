import { describe, expect, it } from 'vitest'
import type { PluginMarketplaceHostListing } from '../../../../../preload/api/plugins/plugin-host-api'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import {
  pluginListEntryFromInstalled,
  pluginListEntryFromListing,
  type PluginListEntry
} from '../list/plugin-list-entries'
import { pluginSourceReadmeUrl } from './plugin-source-links'

const MIRROR = 'https://github.com/stablyai/orca-community-mirror.git'
const COMMIT = '87d2b2227e4aeb3816864d8d96b03ae276342da2'

function catalogEntry(
  pluginKey: string,
  source: { url: string; path?: string },
  release: { repository?: string; sourceUnavailable?: true }
): PluginListEntry {
  const listing: PluginMarketplaceHostListing = {
    marketplaceSourceId: 'community',
    marketplaceName: 'Community',
    marketplaceOwner: 'stablyai',
    marketplaceCommit: 'c1',
    pluginKey,
    source: { kind: 'git', ref: 'main', ...source },
    categories: [],
    official: false,
    bundled: false,
    release: {
      version: '1.0.0',
      commit: COMMIT,
      contentHash: 'e'.repeat(64),
      execution: 'data',
      minimumOrca: '1.4.245',
      ...release
    }
  }
  return pluginListEntryFromListing(listing)
}

function installedEntry(
  pluginKey: string,
  source: Omit<NonNullable<PluginHostListEntry['source']>, 'resolvedCommit' | 'contentHash'>
): PluginListEntry {
  return pluginListEntryFromInstalled({
    pluginKey,
    consentFingerprint: null,
    name: pluginKey,
    version: '1.0.0',
    publisher: 'acme',
    status: 'running',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    hasWorker: false,
    restarts: 0,
    source: { ...source, resolvedCommit: COMMIT, contentHash: 'e'.repeat(64) }
  })
}

describe('pluginSourceReadmeUrl', () => {
  it('links a mirrored plugin to its author repository, since the mirror has no branches', () => {
    const entry = catalogEntry(
      '0xskars.todo-kanso',
      { url: MIRROR },
      { repository: 'https://github.com/0xskars/todo-kanso' }
    )
    expect(pluginSourceReadmeUrl(entry)).toBe(
      `https://github.com/0xskars/todo-kanso/tree/${COMMIT}#readme`
    )
  })

  it('keeps the fetched path when switching to the author repository', () => {
    const entry = catalogEntry(
      'acme.x',
      { url: MIRROR, path: 'plugins/x' },
      { repository: 'https://github.com/acme/x' }
    )
    expect(pluginSourceReadmeUrl(entry)).toBe(
      `https://github.com/acme/x/tree/${COMMIT}/plugins/x#readme`
    )
  })

  it('keeps the fetched repository and path when there is no author repository', () => {
    const entry = catalogEntry(
      'orca.midnight-theme',
      { url: 'https://github.com/stablyai/orca-plugins.git', path: 'plugins/midnight-theme' },
      {}
    )
    expect(pluginSourceReadmeUrl(entry)).toBe(
      `https://github.com/stablyai/orca-plugins/tree/${COMMIT}/plugins/midnight-theme#readme`
    )
  })

  it('falls back to the fetched source when the author repository is unavailable', () => {
    const entry = catalogEntry(
      '0xskars.todo-kanso',
      { url: MIRROR },
      { repository: 'https://github.com/0xskars/todo-kanso', sourceUnavailable: true }
    )
    expect(pluginSourceReadmeUrl(entry)).toBe(
      `https://github.com/stablyai/orca-community-mirror/tree/${COMMIT}#readme`
    )
  })

  it('links an installed marketplace plugin to its author repository with the path', () => {
    const entry = installedEntry('acme.demo', {
      kind: 'marketplace',
      reference: 'stablyai/orca-community-mirror',
      marketplace: { reference: 'community', resolvedCommit: 'c1' },
      url: MIRROR,
      path: 'plugins/demo',
      authorRepository: 'https://github.com/acme/demo'
    })
    expect(pluginSourceReadmeUrl(entry)).toBe(
      `https://github.com/acme/demo/tree/${COMMIT}/plugins/demo#readme`
    )
  })

  it('keeps the path for an installed git plugin', () => {
    const entry = installedEntry('acme.demo', {
      kind: 'git',
      reference: 'https://github.com/acme/mono.git',
      url: 'https://github.com/acme/mono.git',
      path: 'packages/demo'
    })
    expect(pluginSourceReadmeUrl(entry)).toBe(
      `https://github.com/acme/mono/tree/${COMMIT}/packages/demo#readme`
    )
  })
})
