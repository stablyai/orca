import '../../persistence/persistence-test-harness'
import { cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { applyPluginConsent, revokePluginConsent } from '../activation/plugin-enablement'
import * as pluginGit from '../installation/plugin-git-repository'
import { readPluginLockfile } from '../installation/plugin-install'
import { PluginMarketplaceInstaller } from './plugin-marketplace-installer'
import {
  createMarketplaceReviewFixture,
  disposeMarketplaceReviewFixtures,
  REVIEW_CATALOG,
  REVIEW_ENTRY,
  REVIEW_KEY
} from './plugin-marketplace-review.test-fixture'

afterEach(async () => {
  vi.restoreAllMocks()
  await disposeMarketplaceReviewFixtures()
})

it('refuses an old discovery review when a different install has already published', async () => {
  const f = await createMarketplaceReviewFixture()
  const first = await f.install(await f.tree('1.0.0'))
  await f.service.refresh()
  const next = await f.install(await f.tree('1.1.0', 'demo', [{ kind: 'notifications:show' }]))
  expect(next.contentHash).not.toBe(first.contentHash)
  expect(next.consentFingerprint).not.toBe(first.consentFingerprint)
  expect(f.service.findValidPlugin(REVIEW_KEY)?.contentHash).toBe(first.contentHash)
  await expect(
    applyPluginConsent({
      store: f.store,
      pluginService: f.service,
      pluginKey: REVIEW_KEY,
      reviewedFingerprint: first.consentFingerprint,
      decision: 'approve'
    })
  ).rejects.toThrow('changed since its permissions were reviewed')
  expect(f.store.getSettings().pluginConsents).toEqual({})
})

it('approves the same installed offer after another catalog revision and identical reinstall', async () => {
  const f = await createMarketplaceReviewFixture()
  const tree = await f.tree('1.0.0')
  const first = await f.install(tree)
  await f.service.refresh()
  await f.refresh()
  await f.install(tree)
  const entry = (await readPluginLockfile(f.pluginsDir)).plugins[REVIEW_KEY]
  expect(entry.source.kind === 'marketplace' && entry.source.marketplace.resolvedCommit).toBe(
    'c'.repeat(40)
  )
  await applyPluginConsent({
    store: f.store,
    pluginService: f.service,
    pluginKey: REVIEW_KEY,
    reviewedFingerprint: first.consentFingerprint,
    decision: 'approve'
  })
  expect(f.store.getSettings().pluginConsents?.[REVIEW_KEY]).toBe(first.consentFingerprint)
})

it.each(['withdrawn', 'replaced'] as const)(
  'refuses fresh approval when the installed offer is %s',
  async (offer) => {
    const f = await createMarketplaceReviewFixture()
    const installed = await f.install(await f.tree('1.0.0'))
    await f.service.refresh()
    await f.refresh(
      offer === 'withdrawn'
        ? []
        : [{ ...REVIEW_ENTRY, source: { ...REVIEW_ENTRY.source, ref: 'next' } }]
    )
    await expect(
      applyPluginConsent({
        store: f.store,
        pluginService: f.service,
        pluginKey: REVIEW_KEY,
        reviewedFingerprint: installed.consentFingerprint,
        decision: 'approve'
      })
    ).rejects.toThrow('review the plugin again')
    expect(f.store.getSettings().pluginConsents).toEqual({})
  }
)

it('approves a same-byte repository migration only after the new offer passed publication', async () => {
  const f = await createMarketplaceReviewFixture()
  const tree = await f.tree('1.0.0')
  const installed = await f.install(tree)
  await f.service.refresh()
  const provenancePath = join(
    f.pluginsDir,
    REVIEW_KEY,
    '.install-provenance',
    `${installed.contentHash}.json`
  )
  const provenance = await readFile(provenancePath, 'utf8')
  const moved = {
    ...REVIEW_ENTRY,
    source: { ...REVIEW_ENTRY.source, url: 'https://github.com/samples/moved.git' }
  }
  await f.refresh([moved])
  const approve = () =>
    applyPluginConsent({
      store: f.store,
      pluginService: f.service,
      pluginKey: REVIEW_KEY,
      reviewedFingerprint: installed.consentFingerprint,
      decision: 'approve'
    })
  await expect(approve()).rejects.toThrow('review the plugin again')
  expect(f.store.getSettings().pluginConsents).toEqual({})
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
  expect(await installer.install(await installer.preview(f.source.id, REVIEW_KEY))).toMatchObject({
    ok: true,
    repositoryMoved: true
  })
  expect(await readFile(provenancePath, 'utf8')).toBe(provenance)
  await f.service.refresh()
  await approve()
  expect(f.store.getSettings().pluginConsents?.[REVIEW_KEY]).toBe(installed.consentFingerprint)
  f.store.updateSettings({ pluginConsents: {} })
  await f.refresh([
    { ...moved, source: { ...moved.source, url: 'https://github.com/samples/unverified.git' } }
  ])
  await expect(approve()).rejects.toThrow('review the plugin again')
  await f.refresh([])
  await expect(approve()).rejects.toThrow('review the plugin again')
  expect(f.store.getSettings().pluginConsents).toEqual({})
})

it('approves a revalidated offer after its catalog is re-added with another URL spelling', async () => {
  const f = await createMarketplaceReviewFixture()
  const tree = await f.tree('1.0.0')
  const installed = await f.install(tree)
  await f.service.refresh()
  await f.marketplace.removeSource(f.source.id)
  await f.marketplace.addSource({ ...REVIEW_CATALOG, url: 'https://github.com/samples/catalog' })
  vi.spyOn(pluginGit, 'checkoutPluginGitSource').mockImplementation(async ({ destination }) => {
    await cp(tree, destination, { recursive: true })
    return 'b'.repeat(40)
  })
  const installer = new PluginMarketplaceInstaller({
    marketplace: f.marketplace,
    userDataPath: f.root,
    hostVersion: '1.4.0',
    revokeConsent: () => undefined
  })
  expect(await installer.install(await installer.previewInstalledUpdate(REVIEW_KEY))).toMatchObject(
    {
      ok: true
    }
  )
  await f.service.refresh()
  await applyPluginConsent({
    store: f.store,
    pluginService: f.service,
    pluginKey: REVIEW_KEY,
    reviewedFingerprint: installed.consentFingerprint,
    decision: 'approve'
  })
  expect(f.store.getSettings().pluginConsents?.[REVIEW_KEY]).toBe(installed.consentFingerprint)
})
