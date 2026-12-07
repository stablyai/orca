import '../../persistence/persistence-test-harness'
import { cp } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import {
  pluginApprovalFingerprint,
  PluginApprovalRequiredError
} from '../../../shared/plugins/approval/plugin-cli-approval'
import { applyPluginConsent, revokePluginConsent } from '../activation/plugin-enablement'
import * as pluginGit from '../installation/plugin-git-repository'
import * as pluginGitRefs from '../installation/plugin-git-ref-resolution'
import { readPluginLockfile } from '../installation/plugin-install'
import { PluginMarketplaceInstaller } from '../catalog/plugin-marketplace-installer'
import {
  createMarketplaceReviewFixture,
  disposeMarketplaceReviewFixtures,
  REVIEW_KEY
} from '../catalog/plugin-marketplace-review.test-fixture'
import { catalogInstallCandidate } from './plugin-cli-catalog-candidates'
import { gitInstallCandidate } from './plugin-cli-install-candidates'
import { settlePluginCliCandidate, type PluginCliInstallDeps } from './plugin-cli-install'
import { pluginInstallSourceLines } from '../../../shared/plugins/installation/plugin-install-source-info'

afterEach(async () => {
  vi.restoreAllMocks()
  await disposeMarketplaceReviewFixtures()
})

it('keeps a shadowing development folder as the approval subject after a catalog copy lands', async () => {
  const devPluginPaths: string[] = []
  const f = await createMarketplaceReviewFixture(devPluginPaths)
  const tree = await f.tree('1.0.0')
  devPluginPaths.push(await f.tree('2.0.0'))
  vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(async ({ destination }) => {
    await cp(tree, destination, { recursive: true })
    return 'a'.repeat(40)
  })
  const installer = new PluginMarketplaceInstaller({
    marketplace: f.marketplace,
    userDataPath: f.root,
    hostVersion: '1.4.0',
    revokeConsent: (pluginKey) =>
      revokePluginConsent({ store: f.store, pluginService: f.service, pluginKey })
  })
  const catalogs = { marketplace: f.marketplace, installer }
  const candidate = await catalogInstallCandidate(
    {
      userDataPath: f.root,
      hostVersion: '1.4.0',
      executionHost: 'the Orca host',
      blockedPluginReason: () => null
    },
    catalogs,
    REVIEW_KEY,
    undefined
  )
  try {
    const failure: unknown = await settlePluginCliCandidate(
      {
        service: f.service,
        catalogs,
        applyConsent: (request) =>
          applyPluginConsent({ store: f.store, pluginService: f.service, ...request }),
        executionHost: 'the Orca host',
        caller: undefined
      },
      candidate,
      'install',
      pluginApprovalFingerprint({
        pluginKey: candidate.pluginKey,
        manifest: candidate.manifest,
        consentFingerprint: candidate.consentFingerprint,
        contentIdentity: candidate.contentHash,
        isDev: false
      })
    ).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(PluginApprovalRequiredError)
    if (!(failure instanceof PluginApprovalRequiredError)) {
      throw new Error('expected the development folder to require its own approval')
    }
    expect(failure.data).toMatchObject({
      pluginKey: 'samples.demo',
      version: '2.0.0',
      isDev: true,
      grants: { execution: 'declarative' }
    })
    expect(failure.data.source).toBeUndefined()
    expect(failure.data.installed).toBeUndefined()
    expect((await readPluginLockfile(f.pluginsDir)).plugins[REVIEW_KEY].version).toBe('1.0.0')
    expect(f.store.getSettings().pluginConsents).toEqual({})
  } finally {
    await candidate.dispose()
  }
})

it('reports the ref and commit a same-file reinstall kept, and names the one it asked for', async () => {
  const f = await createMarketplaceReviewFixture()
  const tree = await f.tree('1.0.0')
  const url = 'https://github.com/samples/demo.git'
  const tagCommit = 'a'.repeat(40)
  const branchCommit = 'b'.repeat(40)
  vi.spyOn(pluginGitRefs, 'resolvePluginGitSource').mockImplementation(async (input) => ({
    ok: true,
    url: input.url,
    kind: input.ref === 'main' ? 'branch' : 'tag',
    ref: input.ref,
    commit: input.ref === 'main' ? branchCommit : tagCommit
  }))
  // Why the same tree for both refs: the branch has moved on to a commit with identical files.
  vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(
    async ({ destination, ref }) => {
      await cp(tree, destination, { recursive: true })
      return ref
    }
  )
  const host = {
    userDataPath: f.root,
    hostVersion: '1.4.0',
    executionHost: 'the Orca host',
    blockedPluginReason: () => null
  }
  const installer = new PluginMarketplaceInstaller({
    marketplace: f.marketplace,
    userDataPath: f.root,
    hostVersion: '1.4.0',
    revokeConsent: (pluginKey) =>
      revokePluginConsent({ store: f.store, pluginService: f.service, pluginKey })
  })
  const deps: PluginCliInstallDeps = {
    service: f.service,
    catalogs: { marketplace: f.marketplace, installer },
    applyConsent: (request) =>
      applyPluginConsent({ store: f.store, pluginService: f.service, ...request }),
    executionHost: 'the Orca host',
    caller: undefined
  }
  const install = async (ref: string) => {
    const candidate = await gitInstallCandidate(host, { url, ref })
    if (!candidate) {
      throw new Error('expected a candidate')
    }
    try {
      return await settlePluginCliCandidate(
        deps,
        candidate,
        'install',
        pluginApprovalFingerprint({
          pluginKey: candidate.pluginKey,
          manifest: candidate.manifest,
          consentFingerprint: candidate.consentFingerprint,
          contentIdentity: candidate.contentHash,
          isDev: false
        })
      )
    } finally {
      await candidate.dispose()
    }
  }

  const first = await install('v1.0.0')
  expect(first).toMatchObject({
    resolvedCommit: tagCommit,
    source: { kind: 'git', official: false, ref: 'v1.0.0', commit: tagCommit }
  })
  expect(first.requestedSource).toBeUndefined()

  const again = await install('main')
  expect(again.contentHash).toBe(first.contentHash)
  expect(again).toMatchObject({
    resolvedCommit: tagCommit,
    source: { kind: 'git', official: false, url, ref: 'v1.0.0', commit: tagCommit },
    requestedSource: { kind: 'git', ref: 'main', commit: branchCommit }
  })
  expect((await readPluginLockfile(f.pluginsDir)).plugins[REVIEW_KEY]).toMatchObject({
    source: { kind: 'git', url, ref: 'v1.0.0' },
    resolvedCommit: tagCommit
  })
})

it('omits requested provenance when only the catalog commit changed on a same-file reinstall', async () => {
  const f = await createMarketplaceReviewFixture()
  const tree = await f.tree('1.0.0')
  await f.install(tree)
  await f.refresh()
  vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(async ({ destination }) => {
    await cp(tree, destination, { recursive: true })
    return 'a'.repeat(40)
  })
  const installer = new PluginMarketplaceInstaller({
    marketplace: f.marketplace,
    userDataPath: f.root,
    hostVersion: '1.4.0',
    revokeConsent: (pluginKey) =>
      revokePluginConsent({ store: f.store, pluginService: f.service, pluginKey })
  })
  const catalogs = { marketplace: f.marketplace, installer }
  const candidate = await catalogInstallCandidate(
    {
      userDataPath: f.root,
      hostVersion: '1.4.0',
      executionHost: 'the Orca host',
      blockedPluginReason: () => null
    },
    catalogs,
    REVIEW_KEY,
    undefined
  )
  try {
    const result = await settlePluginCliCandidate(
      {
        service: f.service,
        catalogs,
        applyConsent: (request) =>
          applyPluginConsent({ store: f.store, pluginService: f.service, ...request }),
        executionHost: 'the Orca host',
        caller: undefined
      },
      candidate,
      'install',
      pluginApprovalFingerprint({
        pluginKey: candidate.pluginKey,
        manifest: candidate.manifest,
        consentFingerprint: candidate.consentFingerprint,
        contentIdentity: candidate.contentHash,
        isDev: false
      })
    )

    expect(result.requestedSource).toBeUndefined()
    expect(result.source).toMatchObject({
      kind: 'catalog',
      official: false,
      repository: 'github.com/samples/demo',
      ref: 'main',
      commit: 'a'.repeat(40)
    })
    expect(pluginInstallSourceLines(result.source)).toContain(
      'Make sure you trust samples: this plugin is not from Orca and Orca has not checked this repository, so only install it if you trust samples.'
    )
    expect((await readPluginLockfile(f.pluginsDir)).plugins[REVIEW_KEY]).toMatchObject({
      source: { marketplace: { resolvedCommit: 'c'.repeat(40) } },
      resolvedCommit: 'a'.repeat(40)
    })
  } finally {
    await candidate.dispose()
  }
})
