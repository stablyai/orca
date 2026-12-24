import { expect, it } from 'vitest'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { buildPluginListEntries } from '../list/plugin-list-entries'
import { pluginUpdateAction, type CheckedGitUpdate } from './plugin-git-updates'

const url = 'https://example.org/demo/theme.git'
const source = {
  kind: 'git',
  url,
  reference: url,
  ref: 'v0.1.2',
  resolvedCommit: 'a'.repeat(40),
  contentHash: 'b'.repeat(64)
} as const
const plugin: PluginHostListEntry = {
  pluginKey: 'demo.theme',
  name: 'Theme',
  publisher: 'demo',
  version: '0.1.2',
  consentFingerprint: 'approved',
  status: 'idle',
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  capabilities: [],
  panels: [],
  commands: [],
  hasWorker: false,
  restarts: 0,
  source
}
const listing = {
  marketplaceSourceId: 'other',
  marketplaceName: 'Other',
  marketplaceOwner: 'other',
  marketplaceCommit: 'c'.repeat(40),
  pluginKey: 'demo.theme',
  source: { kind: 'git', url, ref: 'v9.0.0' } as const,
  version: '9.0.0',
  categories: [],
  official: false,
  bundled: false
}

it('only offers a checked Git candidate for the original install, even with a matching catalog key', () => {
  const gitUpdates = new Map<string, CheckedGitUpdate>()
  const row = (installed: PluginHostListEntry = plugin) =>
    buildPluginListEntries([installed], [listing], { gitUpdates }).installed[0]!

  expect(buildPluginListEntries([plugin], [listing]).installed[0]?.updatable).toBe(false)
  expect(row()).toMatchObject({ updatable: true, updateVersion: null })
  expect(pluginUpdateAction(row(), 'update')).toBeNull()
  gitUpdates.set('demo.theme', {
    source,
    candidate: {
      status: 'available',
      currentVersion: '0.1.2',
      version: '0.1.3',
      candidateId: 'candidate'
    }
  })
  expect(row().updateVersion).toBe('0.1.3')
  expect(pluginUpdateAction(row(), 'check')?.kind).toBe('check')
  expect(pluginUpdateAction(row(), 'update')).toEqual({
    kind: 'update',
    pluginKey: 'demo.theme',
    candidateId: 'candidate'
  })
  const branch = row({ ...plugin, source: { ...source, ref: 'main' } })
  expect(branch).toMatchObject({ updatable: true, updateVersion: null })
  expect(pluginUpdateAction(branch, 'update')).toBeNull()
  expect(
    row({ ...plugin, source: { ...source, resolvedCommit: 'd'.repeat(40) } }).updateVersion
  ).toBeNull()
  const pin = row({ ...plugin, source: { ...source, ref: 'a'.repeat(40) } })
  expect(pin.updatable).toBe(false)
  expect(pluginUpdateAction(pin, 'check')).toBeNull()
  const catalog = row({ ...plugin, source: { ...source, kind: 'marketplace' } })
  expect(catalog.updateVersion).toBe('9.0.0')
  expect(pluginUpdateAction(catalog, 'update')).toEqual({ kind: 'catalog' })
})
