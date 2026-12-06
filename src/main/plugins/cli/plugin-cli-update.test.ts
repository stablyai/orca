import '../../persistence/persistence-test-harness'
import { cp } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { buildPluginApprovalRequest } from '../../../shared/plugins/approval/plugin-cli-approval'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { applyPluginConsent, revokePluginConsent } from '../activation/plugin-enablement'
import * as pluginGit from '../installation/plugin-git-repository'
import * as pluginRename from '../../filesystem/windows-rename-retry'
import { serializePluginMutation } from '../installation/plugin-mutation-queue'
import { PluginMarketplaceInstaller } from '../catalog/plugin-marketplace-installer'
import {
  createMarketplaceReviewFixture,
  disposeMarketplaceReviewFixtures,
  REVIEW_KEY
} from '../catalog/plugin-marketplace-review.test-fixture'
import { updateAllApprovalError, updateAllPluginsFromCli } from './plugin-cli-update'
import type { PluginCliInstallDeps } from './plugin-cli-install'

afterEach(async () => {
  vi.restoreAllMocks()
  await disposeMarketplaceReviewFixtures()
})

// Why data: a content-only plugin asks for nothing new, so only a move to another repository needs approval.
const manifest = pluginManifestSchema.parse({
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

it('names the access growth on a waiting row, so it reads the same as the structured reason', () => {
  const request = buildPluginApprovalRequest(
    {
      pluginKey: 'samples.demo',
      manifest,
      consentFingerprint: 'fingerprint',
      contentIdentity: 'new-hash',
      isDev: false
    },
    'update',
    {
      update: {
        fromVersion: '1.0.0',
        growth: { capabilities: ['workspace:write'], execution: null, contributions: [] },
        repositoryMoved: null
      }
    }
  )
  const error = updateAllApprovalError({ updates: [], approvals: [request], failed: [] })

  expect(error?.message).toContain(
    `- samples.demo 1.1.0: Updating 1.0.0 → 1.1.0 asks for more access: capability workspace:write. ${request.grants.executionDescription} Fingerprint: ${request.approvalFingerprint}`
  )
  expect(error?.message).not.toContain('different repository')
})

async function createApprovedUpdateFixture(devPluginPaths: string[] = []) {
  const f = await createMarketplaceReviewFixture(devPluginPaths)
  const installed = await f.install(await f.tree('1.0.0'))
  await f.service.refresh()
  await applyPluginConsent({
    store: f.store,
    pluginService: f.service,
    pluginKey: REVIEW_KEY,
    reviewedFingerprint: installed.consentFingerprint,
    decision: 'approve'
  })
  const installer = new PluginMarketplaceInstaller({
    marketplace: f.marketplace,
    userDataPath: f.root,
    hostVersion: '1.4.0',
    revokeConsent: (pluginKey) =>
      revokePluginConsent({ store: f.store, pluginService: f.service, pluginKey }),
    reconcileConsent: () => f.service.reconcileActivationState()
  })
  const deps: PluginCliInstallDeps = {
    service: f.service,
    catalogs: { marketplace: f.marketplace, installer },
    applyConsent: (request) =>
      applyPluginConsent({ store: f.store, pluginService: f.service, ...request }),
    executionHost: 'the Orca host',
    caller: undefined
  }
  return { ...f, installer, deps }
}

it.each([true, false])(
  'reports a landed batch update separately from the development copy that needs approval (final lock readable: %s)',
  async (finalLockReadable) => {
    const devPluginPaths: string[] = []
    const f = await createApprovedUpdateFixture(devPluginPaths)
    const next = await f.tree('1.1.0')
    const dev = await f.tree('2.0.0', 'demo', [{ kind: 'notifications:show' }])
    vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(async ({ destination }) => {
      await cp(next, destination, { recursive: true })
      return 'b'.repeat(40)
    })
    let published = false
    const rename = pluginRename.renameWithWindowsRetry
    vi.spyOn(pluginRename, 'renameWithWindowsRetry').mockImplementation(async (from, to) => {
      await rename(from, to)
      if (from.endsWith('.staging')) {
        devPluginPaths.push(dev)
        published = true
      }
    })
    const readLock = f.installer.readInstallLockfile.bind(f.installer)
    vi.spyOn(f.installer, 'readInstallLockfile').mockImplementation(async () => {
      if (published && !finalLockReadable) {
        throw new Error('final lockfile is unavailable')
      }
      return readLock()
    })
    const result = await updateAllPluginsFromCli(f.deps)
    expect(result.installedCopies).toMatchObject([{ pluginKey: 'samples.demo', version: '1.1.0' }])
    expect(result.approvals).toMatchObject([
      {
        pluginKey: 'samples.demo',
        version: '2.0.0',
        isDev: true,
        grants: { capabilities: [{ kind: 'notifications:show' }] }
      }
    ])
    expect(result.approvals[0].source).toBeUndefined()
    expect(result.approvals[0].installed).toBeUndefined()
    const error = updateAllApprovalError(result)
    expect(error?.data.approvals).toBe(result.approvals)
    expect(error?.message).toContain(
      'samples.demo 1.1.0 is installed. Approval is required for the development copy samples.demo 2.0.0.'
    )
    expect(error?.message).not.toContain('before they install')
  }
)

it('does not attribute another install of the same plugin to a batch waiting for approval', async () => {
  const f = await createApprovedUpdateFixture()
  const next = await f.tree('1.1.0', 'demo', [{ kind: 'notifications:show' }])
  const concurrentTree = await f.tree('2.0.0')
  let concurrentHash: string | undefined
  vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(async ({ destination }) => {
    await cp(next, destination, { recursive: true })
    const installed = await serializePluginMutation(f.pluginsDir, () => f.install(concurrentTree))
    concurrentHash = installed.contentHash
    return 'b'.repeat(40)
  })
  const result = await updateAllPluginsFromCli(f.deps)
  expect((await f.installer.readInstallLockfile()).plugins[REVIEW_KEY]).toMatchObject({
    version: '2.0.0',
    contentHash: concurrentHash
  })
  expect(result.updates).toEqual([])
  expect(result.approvals).toMatchObject([
    { pluginKey: REVIEW_KEY, version: '1.1.0', isDev: false }
  ])
  expect(result.installedCopies).toBeUndefined()
  const error = updateAllApprovalError(result)
  expect(error?.message).toContain('need approval before they install')
  expect(error?.message).not.toContain('is installed')
})
