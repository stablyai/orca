import { readPersistedStateJson } from '../../persistence/persistence-test-harness'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { applyPluginConsent, revokePluginConsent } from '../activation/plugin-enablement'
import { readInstalledCatalogOffer } from '../installation/plugin-install-provenance'
import * as pluginGit from '../installation/plugin-git-repository'
import { PluginMarketplaceInstaller } from './plugin-marketplace-installer'
import {
  createMarketplaceReviewFixture,
  disposeMarketplaceReviewFixtures,
  REVIEW_ENTRY,
  REVIEW_KEY
} from './plugin-marketplace-review.test-fixture'

afterEach(async () => {
  vi.restoreAllMocks()
  await disposeMarketplaceReviewFixtures()
})

it('preserves a pre-existing valid rollback directory when reusing its bytes is refused', async () => {
  const f = await createMarketplaceReviewFixture()
  const previous = await f.tree('1.0.0')
  await f.install(previous)
  await f.install(await f.tree('1.1.0'))
  vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(async ({ destination }) => {
    await cp(previous, destination, { recursive: true })
    return 'a'.repeat(40)
  })
  const installer = new PluginMarketplaceInstaller({
    marketplace: f.marketplace,
    userDataPath: f.root,
    hostVersion: '1.4.0',
    revokeConsent: async () => undefined
  })
  const preview = await installer.previewInstalledUpdate(REVIEW_KEY)
  const guard = f.marketplace.withSourceSnapshot.bind(f.marketplace)
  vi.spyOn(f.marketplace, 'withSourceSnapshot').mockImplementation(
    async <T>(sourceId: string, write: () => T | Promise<T>): Promise<T> => {
      await f.refresh([])
      return guard(sourceId, write)
    }
  )
  expect(await installer.install(preview)).toEqual({
    ok: false,
    error: 'marketplace changed after preview; review the plugin again'
  })
  expect(await installer.rollbackVersion(REVIEW_KEY)).toBe('1.0.0')
  expect(await installer.rollback(REVIEW_KEY)).toMatchObject({ ok: true, version: '1.0.0' })
})

it('requires review after rollback when the single offer receipt names a newer identity', async () => {
  const f = await createMarketplaceReviewFixture()
  let tree = await f.tree('1.0.0')
  const first = await f.install(tree)
  await f.service.refresh()
  await f.refresh([
    {
      ...REVIEW_ENTRY,
      source: { ...REVIEW_ENTRY.source, url: 'https://github.com/samples/moved.git' }
    }
  ])
  vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(async ({ destination }) => {
    await cp(tree, destination, { recursive: true })
    return 'b'.repeat(40)
  })
  const installer = new PluginMarketplaceInstaller({
    marketplace: f.marketplace,
    userDataPath: f.root,
    hostVersion: '1.4.0',
    revokeConsent: (pluginKey) =>
      revokePluginConsent({ store: f.store, pluginService: f.service, pluginKey }),
    reconcileConsent: () => f.service.reconcileActivationState()
  })
  expect(await installer.install(await installer.previewInstalledUpdate(REVIEW_KEY))).toMatchObject(
    {
      ok: true,
      version: '1.0.0'
    }
  )
  await f.service.refresh()
  await applyPluginConsent({
    store: f.store,
    pluginService: f.service,
    pluginKey: REVIEW_KEY,
    reviewedFingerprint: first.consentFingerprint,
    decision: 'approve'
  })
  tree = await f.tree('1.1.0')
  expect(await installer.install(await installer.previewInstalledUpdate(REVIEW_KEY))).toMatchObject(
    {
      ok: true,
      version: '1.1.0'
    }
  )
  expect(await installer.rollback(REVIEW_KEY)).toMatchObject({ ok: true, version: '1.0.0' })
  await f.service.refresh()
  expect((await readInstalledCatalogOffer(join(f.pluginsDir, REVIEW_KEY)))?.version).toBe('1.1.0')
  await expect(
    applyPluginConsent({
      store: f.store,
      pluginService: f.service,
      pluginKey: REVIEW_KEY,
      reviewedFingerprint: first.consentFingerprint,
      decision: 'approve'
    })
  ).rejects.toThrow('review the plugin again')
  await f.store.flushOrThrow()
  expect(
    JSON.parse(readPersistedStateJson(join(f.root, 'settings.json'))).settings.pluginConsents
  ).toEqual({})
})
