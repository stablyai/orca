import { describe, expect, it, vi } from 'vitest'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginInstallSourceInfo } from '../../../shared/plugins/installation/plugin-install-source-info'
import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { installCatalogReleaseWithApproval } from '../catalog/plugin-update-approval'
import { settlePluginCliCandidate, type PluginCliInstallDeps } from './plugin-cli-install'
import type { PluginCliInstallCandidate } from './plugin-cli-install-candidates'

vi.mock('../catalog/plugin-update-approval', () => ({
  readApprovedPredecessor: () => null,
  readPreviewAccessGrowth: vi.fn(),
  installCatalogReleaseWithApproval: vi.fn()
}))

const URL = 'https://github.com/acme/good.git'
const KEPT_COMMIT = 'a'.repeat(40)
const REQUESTED_COMMIT = 'b'.repeat(40)

const parsed = parsePluginManifest({
  manifestVersion: 1,
  id: 'good',
  publisher: 'acme',
  name: 'Good',
  version: '1.0.0',
  engines: { orca: '>=1.0.0' },
  pluginApi: 1,
  contributes: { panels: [], commands: [], events: [] },
  capabilities: []
})
if (!parsed.ok) {
  throw new Error('expected a valid manifest')
}

const REQUESTED: PluginInstallSourceInfo = {
  kind: 'git',
  official: false,
  publisher: 'acme',
  repository: 'github.com/acme/good',
  url: URL,
  ref: 'main',
  commit: REQUESTED_COMMIT,
  path: null,
  catalog: null
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settle reads only these members when nothing is installed or running.
const DEPS = {
  service: { findValidPlugin: () => null },
  catalogs: { installer: { readInstallLockfile: async () => ({ version: 1, plugins: {} }) } },
  applyConsent: async () => {},
  executionHost: 'the Orca host',
  caller: undefined
} as unknown as PluginCliInstallDeps

const CANDIDATE: PluginCliInstallCandidate = {
  pluginKey: 'acme.good',
  manifest: parsed.manifest,
  contentHash: 'c'.repeat(64),
  consentFingerprint: 'fingerprint',
  resolvedCommit: REQUESTED_COMMIT,
  source: REQUESTED,
  location: { kind: 'repository', url: URL },
  install: async () => ({ ok: false, error: 'mocked' }),
  dispose: async () => {}
}

function keptRecord(ref: string, resolvedCommit: string): PluginLockEntry {
  return {
    pluginKey: 'acme.good',
    version: '1.0.0',
    source: { kind: 'git', url: URL, ref },
    resolvedCommit,
    contentHash: 'c'.repeat(64),
    consentFingerprint: 'fingerprint',
    installedAt: 1
  }
}

function settleKeeping(kept: PluginLockEntry, source = REQUESTED) {
  vi.mocked(installCatalogReleaseWithApproval).mockResolvedValue({
    ok: true,
    pluginKey: 'acme.good',
    version: '1.0.0',
    contentHash: 'c'.repeat(64),
    consentFingerprint: 'fingerprint',
    resolvedCommit: REQUESTED_COMMIT,
    kept,
    needsReview: false
  })
  return settlePluginCliCandidate(DEPS, { ...CANDIDATE, source }, 'install', undefined)
}

describe('settlePluginCliCandidate with a kept record', () => {
  it('reports the kept ref and commit and names the requested source', async () => {
    const result = await settleKeeping(keptRecord('v1.0.0', KEPT_COMMIT))

    expect(result).toMatchObject({
      resolvedCommit: KEPT_COMMIT,
      source: { kind: 'git', official: false, url: URL, ref: 'v1.0.0', commit: KEPT_COMMIT },
      requestedSource: REQUESTED
    })
  })

  it('omits the requested source when only the catalog commit differs', async () => {
    const catalogUrl = 'https://github.com/acme/catalog.git'
    const requested: PluginInstallSourceInfo = {
      ...REQUESTED,
      kind: 'catalog',
      catalog: { id: 'acme', name: 'Acme', url: catalogUrl, official: false }
    }
    const kept: PluginLockEntry = {
      ...keptRecord('main', REQUESTED_COMMIT),
      source: {
        kind: 'marketplace',
        marketplace: { url: catalogUrl, ref: 'main', resolvedCommit: 'd'.repeat(40) },
        plugin: { url: URL, ref: 'main' }
      }
    }

    const result = await settleKeeping(kept, requested)

    expect(result.source).toMatchObject({ kind: 'catalog', ref: 'main', commit: REQUESTED_COMMIT })
    expect(result.requestedSource).toBeUndefined()
  })
})
