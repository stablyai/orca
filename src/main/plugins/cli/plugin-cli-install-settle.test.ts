import { describe, expect, it, vi } from 'vitest'
import {
  installCatalogReleaseWithApproval,
  readApprovedPredecessor,
  readPreviewAccessGrowth
} from '../catalog/plugin-update-approval'
import {
  approvalCarryOverWhy,
  buildPluginApprovalRequest,
  PLUGIN_APPROVAL_REQUIRED_CODE,
  PLUGIN_INSTALL_FAILED_CODE,
  PluginApprovalRequiredError
} from '../../../shared/plugins/approval/plugin-cli-approval'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { approvePluginFromCli } from './plugin-cli-approval'
import { settlePluginCliCandidate, type PluginCliInstallDeps } from './plugin-cli-install'
import type { PluginCliInstallCandidate } from './plugin-cli-install-candidates'

// Why these three: settling reads only them, and the update is never a repository move or an access grant.
vi.mock('../catalog/plugin-update-approval', () => ({
  installCatalogReleaseWithApproval: vi.fn(),
  readApprovedPredecessor: vi.fn(() => null),
  readPreviewAccessGrowth: vi.fn()
}))
// Why: the post-write approval is the step under test; its outcome is set per case.
vi.mock('./plugin-cli-approval', () => ({ approvePluginFromCli: vi.fn() }))

const URL = 'https://github.com/samples/demo.git'
const OTHER_URL = 'https://github.com/other/demo.git'
const PLUGIN_KEY = 'samples.demo'
const NEW_HASH = 'new-hash'

// Why data: a content-only plugin's approval is not asked before the write, so only the post-write step can refuse.
const dataManifest = pluginManifestSchema.parse({
  manifestVersion: 2,
  id: 'demo',
  publisher: 'samples',
  name: 'Demo',
  version: '1.1.0',
  execution: 'data',
  license: 'MIT',
  engines: { orca: '>=1.4.248' },
  capabilities: [],
  contributes: {}
})

type InstalledFixture = {
  version: string
  contentHash: string
  /** Where the lockfile says the installed bytes came from; defaults to the candidate's repository. */
  url?: string
  /** The commit the lockfile recorded; defaults to a commit that differs from the candidate's. */
  commit?: string | null
  /** The ref the lockfile recorded for a Git source; defaults to the candidate's `main`. */
  ref?: string
  /** A whole recorded source, e.g. the bundled copy or a catalog install; overrides `url` and `ref`. */
  source?:
    | { kind: 'bundled'; bundleId: string }
    | {
        kind: 'marketplace'
        marketplace: { url: string; ref: string; resolvedCommit: string }
        plugin: { url: string; ref: string }
      }
}

const CATALOG_URL = 'https://github.com/orca/catalog.git'
const OFFICIAL_CATALOG = {
  id: 'official-id',
  name: 'Orca catalog',
  url: CATALOG_URL,
  official: true
}

function lockOf(installed: InstalledFixture | null) {
  return {
    plugins: installed
      ? {
          [PLUGIN_KEY]: {
            pluginKey: PLUGIN_KEY,
            version: installed.version,
            contentHash: installed.contentHash,
            resolvedCommit: installed.commit === undefined ? 'a'.repeat(40) : installed.commit,
            source: installed.source ?? {
              kind: 'git',
              url: installed.url ?? URL,
              ref: installed.ref ?? 'main'
            }
          }
        }
      : {}
  }
}

/**
 * Settles an update of 1.1.0 bytes. The lockfile is read twice: `before` when settling starts, and
 * `installed` after the write, which is what recovery reads.
 */
function settle(
  installed: InstalledFixture | null,
  options: {
    action?: 'install' | 'update'
    before?: InstalledFixture | null
    /** The request is a catalog listing rather than a Git URL. */
    requestedFromCatalog?: boolean
    /** The catalogs configured on this host; the retained record's catalog is looked up here. */
    catalogs?: { id: string; name: string; url: string; official: boolean }[]
  } = {}
) {
  const readInstallLockfile = vi
    .fn()
    .mockResolvedValueOnce(lockOf(options.before ?? null))
    .mockResolvedValue(lockOf(installed))
  const requestedSource = options.requestedFromCatalog
    ? {
        kind: 'catalog',
        official: false,
        publisher: 'samples',
        repository: 'github.com/samples/demo',
        url: URL,
        ref: 'main',
        commit: 'b'.repeat(40),
        path: null,
        catalog: { id: 'official-id', name: 'Orca catalog', url: CATALOG_URL, official: true }
      }
    : { kind: 'git', url: URL, ref: 'main' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture carries only the fields settling reads
  const candidate = {
    pluginKey: PLUGIN_KEY,
    manifest: dataManifest,
    contentHash: NEW_HASH,
    consentFingerprint: 'fingerprint',
    resolvedCommit: 'b'.repeat(40),
    source: requestedSource,
    location: { kind: 'repository', url: URL },
    install: vi.fn(),
    dispose: async () => undefined
  } as unknown as PluginCliInstallCandidate
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the catalog lockfile and approval fields settling touches are provided
  const deps = {
    service: {
      options: { getPluginConsents: () => ({}), getDisabledPlugins: () => [] },
      findValidPlugin: () => null,
      recordApprovalAudit: async () => undefined
    },
    catalogs: {
      installer: { readInstallLockfile },
      marketplace: {
        listSources: async () =>
          (options.catalogs ?? []).map((catalog) => ({
            id: catalog.id,
            official: catalog.official,
            source: { url: catalog.url },
            marketplace: { name: catalog.name }
          }))
      }
    },
    applyConsent: vi.fn(),
    executionHost: 'the Orca host',
    caller: undefined
  } as unknown as PluginCliInstallDeps
  return settlePluginCliCandidate(deps, candidate, options.action ?? 'update', undefined)
}

function failureOf(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => null,
    (error: unknown) => error
  )
}

/** The write landed: the install reports the new bytes, and the approval step is what settles next. */
function landedInstall(needsReview: boolean) {
  return {
    ok: true as const,
    pluginKey: PLUGIN_KEY,
    version: '1.1.0',
    contentHash: NEW_HASH,
    consentFingerprint: 'fingerprint',
    resolvedCommit: 'b'.repeat(40),
    needsReview
  }
}

describe('settlePluginCliCandidate after a failure', () => {
  it('reports the installed version when a step after the write fails', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockRejectedValueOnce(
      new Error('catalog refresh failed')
    )
    const failure = await failureOf(settle({ version: '1.1.0', contentHash: NEW_HASH }))
    expect(failure).toMatchObject({
      code: PLUGIN_INSTALL_FAILED_CODE,
      message:
        'samples.demo 1.1.0 is installed, but finishing the install failed: catalog refresh failed',
      data: { pluginKey: PLUGIN_KEY, version: '1.1.0', installed: true }
    })
  })

  it('keeps the original error when the target version did not land', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockRejectedValueOnce(
      new Error('catalog refresh failed')
    )
    await expect(settle({ version: '1.0.0', contentHash: 'old-hash' })).rejects.toThrow(
      'catalog refresh failed'
    )
  })

  it('keeps the original error when nothing is installed', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockRejectedValueOnce(
      new Error('catalog refresh failed')
    )
    await expect(settle(null)).rejects.toThrow('catalog refresh failed')
  })

  it('keeps the original error when the same bytes came from another repository', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockRejectedValueOnce(
      new Error('catalog refresh failed')
    )
    // Why: same version and bytes, but the lockfile's install came from a different repository.
    const failure = await failureOf(
      settle({ version: '1.1.0', contentHash: NEW_HASH, url: OTHER_URL })
    )
    expect(failure).toBeInstanceOf(Error)
    expect(failure).toMatchObject({ message: 'catalog refresh failed' })
    expect(failure).not.toMatchObject({ code: PLUGIN_INSTALL_FAILED_CODE })
  })

  it('keeps its approval error and names the installed version when approval is owed after the write', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(true))
    const request = buildPluginApprovalRequest(
      {
        pluginKey: PLUGIN_KEY,
        manifest: dataManifest,
        consentFingerprint: 'fingerprint',
        contentIdentity: NEW_HASH,
        isDev: false
      },
      'install'
    )
    vi.mocked(approvePluginFromCli).mockRejectedValueOnce(new PluginApprovalRequiredError(request))
    const failure = await failureOf(
      settle({ version: '1.1.0', contentHash: NEW_HASH }, { action: 'install' })
    )
    expect(failure).toBeInstanceOf(PluginApprovalRequiredError)
    expect(failure).toMatchObject({
      code: PLUGIN_APPROVAL_REQUIRED_CODE,
      message: expect.stringMatching(
        /^samples\.demo 1\.1\.0 is installed, but its approval is still pending\./
      ),
      data: {
        pluginKey: PLUGIN_KEY,
        version: '1.1.0',
        approvalFingerprint: request.approvalFingerprint,
        installed: { version: '1.1.0' },
        source: { kind: 'git', url: URL, ref: 'main' }
      }
    })
  })

  it('keeps the plain approval error when the same bytes came from another repository', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(true))
    const request = buildPluginApprovalRequest(
      {
        pluginKey: PLUGIN_KEY,
        manifest: dataManifest,
        consentFingerprint: 'fingerprint',
        contentIdentity: NEW_HASH,
        isDev: false
      },
      'install'
    )
    const original = new PluginApprovalRequiredError(request)
    vi.mocked(approvePluginFromCli).mockRejectedValueOnce(original)
    const failure = await failureOf(
      settle({ version: '1.1.0', contentHash: NEW_HASH, url: OTHER_URL }, { action: 'install' })
    )
    // Why: the lockfile's install is not this candidate, so the approval error must not claim it.
    expect(failure).toBe(original)
  })
})

describe('settlePluginCliCandidate when the bytes match an installed record', () => {
  it('reports the record source and keeps the requested source apart when another repository published them', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const outcome = await settle(
      { version: '1.1.0', contentHash: NEW_HASH, url: OTHER_URL },
      { action: 'install' }
    )
    expect(outcome.source).toMatchObject({
      kind: 'git',
      url: OTHER_URL,
      repository: 'github.com/other/demo',
      commit: 'a'.repeat(40)
    })
    expect(outcome.requestedSource).toMatchObject({ url: URL })
    expect(outcome.resolvedCommit).toBe('a'.repeat(40))
  })

  it('reports the recorded commit and keeps the requested commit apart when the same repository published the bytes at another commit', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const outcome = await settle({ version: '1.1.0', contentHash: NEW_HASH }, { action: 'install' })
    expect(outcome.source).toMatchObject({ url: URL, commit: 'a'.repeat(40) })
    expect(outcome.requestedSource).toMatchObject({ url: URL })
    expect(outcome.resolvedCommit).toBe('a'.repeat(40))
  })

  it('reports the requested source and no separate request when the record matches the request', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const outcome = await settle(
      { version: '1.1.0', contentHash: NEW_HASH, commit: 'b'.repeat(40) },
      { action: 'install' }
    )
    expect(outcome.source).toMatchObject({ url: URL, ref: 'main' })
    expect(outcome.requestedSource).toBeUndefined()
    expect(outcome.resolvedCommit).toBe('b'.repeat(40))
  })
})

describe('settlePluginCliCandidate source reporting for a retained record', () => {
  it('reports the record ref at the same commit and keeps the requested ref apart', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const outcome = await settle(
      { version: '1.1.0', contentHash: NEW_HASH, commit: 'b'.repeat(40), ref: 'v1.0.0' },
      { action: 'install' }
    )
    expect(outcome.source).toMatchObject({ kind: 'git', url: URL, ref: 'v1.0.0' })
    expect(outcome.requestedSource).toMatchObject({ kind: 'git', url: URL, ref: 'main' })
    expect(outcome.resolvedCommit).toBe('b'.repeat(40))
  })

  it('reports the bundled copy as the installed source when the same bytes were bundled', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const outcome = await settle(
      {
        version: '1.1.0',
        contentHash: NEW_HASH,
        commit: null,
        source: { kind: 'bundled', bundleId: PLUGIN_KEY }
      },
      { action: 'install' }
    )
    expect(outcome.source).toMatchObject({ kind: 'bundled', official: true, url: null })
    expect(outcome.requestedSource).toMatchObject({ kind: 'git', url: URL })
    expect(outcome.resolvedCommit).toBeNull()
  })
})

describe('settlePluginCliCandidate approval owed after a landed update', () => {
  it('names the approved version whose approval did not carry over, not access growth or a move', async () => {
    // Why: a same-access update from an approved version; only the carry-over could leave approval owed.
    vi.mocked(readApprovedPredecessor).mockReturnValueOnce(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only the predecessor's version
      { manifest: { version: '1.0.0' } } as never
    )
    vi.mocked(readPreviewAccessGrowth).mockResolvedValueOnce({
      capabilities: [],
      execution: null,
      contributions: []
    })
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(true))
    const request = buildPluginApprovalRequest(
      {
        pluginKey: PLUGIN_KEY,
        manifest: dataManifest,
        consentFingerprint: 'fingerprint',
        contentIdentity: NEW_HASH,
        isDev: false
      },
      'update'
    )
    vi.mocked(approvePluginFromCli).mockRejectedValueOnce(new PluginApprovalRequiredError(request))
    const failure = await failureOf(
      settle(
        { version: '1.1.0', contentHash: NEW_HASH },
        { action: 'update', before: { version: '1.0.0', contentHash: 'old-hash' } }
      )
    )
    expect(failure).toBeInstanceOf(PluginApprovalRequiredError)
    expect(failure).toMatchObject({
      message: expect.stringContaining(
        'samples.demo 1.1.0 is installed, but its approval is still pending.'
      ),
      data: { installed: { version: '1.1.0' }, why: approvalCarryOverWhy('1.0.0') }
    })
    const message = failure instanceof Error ? failure.message : ''
    expect(message).toContain(approvalCarryOverWhy('1.0.0'))
    expect(message).not.toContain('different repository')
  })
})

describe('settlePluginCliCandidate when a catalog install is retained after its commit changed', () => {
  // Why this record: same bytes and plugin repository as the request, but published at an older commit by a catalog.
  const catalogRecord: InstalledFixture = {
    version: '1.1.0',
    contentHash: NEW_HASH,
    source: {
      kind: 'marketplace',
      marketplace: { url: CATALOG_URL, ref: 'main', resolvedCommit: 'c'.repeat(40) },
      plugin: { url: URL, ref: 'main' }
    }
  }

  it('reports the retained catalog and its official status from the configured catalog', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const outcome = await settle(catalogRecord, {
      action: 'install',
      requestedFromCatalog: true,
      catalogs: [OFFICIAL_CATALOG]
    })
    expect(outcome.source).toMatchObject({
      kind: 'catalog',
      official: true,
      url: URL,
      catalog: { id: 'official-id', name: 'Orca catalog', url: CATALOG_URL, official: true }
    })
    expect(outcome.requestedSource).toMatchObject({ kind: 'catalog', official: false })
    expect(outcome.resolvedCommit).toBe('a'.repeat(40))
  })

  it('keeps a non-official catalog unofficial and still names it', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const community = {
      ...OFFICIAL_CATALOG,
      id: 'community-id',
      name: 'Community',
      official: false
    }
    const outcome = await settle(catalogRecord, {
      action: 'install',
      requestedFromCatalog: true,
      catalogs: [community]
    })
    expect(outcome.source).toMatchObject({
      kind: 'catalog',
      official: false,
      catalog: { id: 'community-id', name: 'Community', official: false }
    })
  })

  it('reports an unconfigured catalog by its repository and never as official', async () => {
    vi.mocked(installCatalogReleaseWithApproval).mockResolvedValueOnce(landedInstall(false))
    const outcome = await settle(catalogRecord, { action: 'install', requestedFromCatalog: true })
    expect(outcome.source).toMatchObject({
      kind: 'catalog',
      official: false,
      catalog: { name: CATALOG_URL, url: CATALOG_URL, official: false }
    })
  })
})
