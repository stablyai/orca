import { describe, expect, it } from 'vitest'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { pluginListEntryFromInstalled } from '../list/plugin-list-entries'
import { pluginAuthor } from './plugin-author'

function authorProvenance(overrides: Partial<PluginHostListEntry>): string | undefined {
  const entry = pluginListEntryFromInstalled({
    pluginKey: 'quibo.quibo-factory',
    consentFingerprint: null,
    name: 'Quibo Factory',
    version: '1.0.0',
    publisher: 'quibo',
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
    ...overrides
  })
  return pluginAuthor(entry, (_key, fallback) => fallback)?.provenance
}

describe('pluginAuthor bundled claim', () => {
  it('is reserved for installs the main process verified as bundled', () => {
    const pinned = { reference: 'main', resolvedCommit: null, contentHash: 'e'.repeat(64) }

    expect(authorProvenance({ bundled: true })).toBe('bundled')
    expect(authorProvenance({ isDev: true })).toBe('manifest')
    expect(
      authorProvenance({ source: { kind: 'local-path', path: '/tmp/quibo-factory', ...pinned } })
    ).toBe('manifest')
    expect(
      authorProvenance({
        source: { kind: 'git', url: 'https://example.com/quibo.git', ...pinned }
      })
    ).toBe('git')
    expect(authorProvenance({})).toBe('unknown')
  })
})
