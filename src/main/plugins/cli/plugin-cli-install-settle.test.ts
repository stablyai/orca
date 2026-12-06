import '../../persistence/persistence-test-harness'
import { cp } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import {
  pluginApprovalFingerprint,
  PluginApprovalRequiredError
} from '../../../shared/plugins/approval/plugin-cli-approval'
import { applyPluginConsent, revokePluginConsent } from '../activation/plugin-enablement'
import * as pluginGit from '../installation/plugin-git-repository'
import { readPluginLockfile } from '../installation/plugin-install'
import { PluginMarketplaceInstaller } from '../catalog/plugin-marketplace-installer'
import {
  createMarketplaceReviewFixture,
  disposeMarketplaceReviewFixtures,
  REVIEW_KEY
} from '../catalog/plugin-marketplace-review.test-fixture'
import { catalogInstallCandidate } from './plugin-cli-catalog-candidates'
import { settlePluginCliCandidate } from './plugin-cli-install'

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
