import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { PluginGitUpdateReview } from '../../../shared/plugins/installation/plugin-git-update-review'
import { buildPluginList } from '../discovery/plugin-list-projection'
import { PluginService } from '../plugin-service'
import { executePluginHostCall } from '../workers/host-api/plugin-host-methods'
import { installStagedPluginTree } from './plugin-install-staging'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { readPluginLockfile } from './plugin-install-lockfile-store'
import { PluginGitSelfUpdater } from './plugin-git-self-update'
import { matchesGitUpdateSource } from './plugin-git-update-source'
import { resolvePluginGitSource } from './plugin-git-ref-resolution'
import { checkoutPluginGitSource } from './plugin-git-repository'
import { stageGitUpdateCandidate } from './plugin-git-update-candidate'
import type * as GitUpdateCandidateModule from './plugin-git-update-candidate'
import { readPreviewAccessGrowth } from '../catalog/plugin-update-approval'
import type * as UpdateApprovalModule from '../catalog/plugin-update-approval'

vi.mock('./plugin-git-ref-resolution', { spy: true })
vi.mock('./plugin-git-repository', { spy: true })
vi.mock('./plugin-git-update-candidate', async (importOriginal) => {
  const actual = await importOriginal<typeof GitUpdateCandidateModule>()
  return { ...actual, stageGitUpdateCandidate: vi.fn(actual.stageGitUpdateCandidate) }
})
vi.mock('../catalog/plugin-update-approval', async (importOriginal) => {
  const actual = await importOriginal<typeof UpdateApprovalModule>()
  return { ...actual, readPreviewAccessGrowth: vi.fn(actual.readPreviewAccessGrowth) }
})

const GIT_SOURCE = {
  kind: 'git' as const,
  url: 'https://example.com/samples/demo.git',
  ref: 'main'
}

it('does not infer version-tag provenance from a version-shaped branch or legacy ref', () => {
  const required = { origin: GIT_SOURCE.url, refKind: 'version-tag' as const }
  const source = { ...GIT_SOURCE, ref: 'v1.0.0' }
  expect(matchesGitUpdateSource(source, required)).toBe(false)
  expect(matchesGitUpdateSource({ ...source, refKind: 'branch' }, required)).toBe(false)
  expect(
    matchesGitUpdateSource(
      { ...source, refKind: 'tag', url: `${source.url}?token=synthetic` },
      required
    )
  ).toBe(false)
  expect(matchesGitUpdateSource({ ...source, refKind: 'tag' }, required)).toBe(true)
})

it('rejects a plugin-provided target or profile at the Host API boundary', async () => {
  const caller = {
    pluginId: 'samples.demo',
    surface: 'panel' as const,
    grantedCapabilities: [],
    services: null
  }
  await expect(
    executePluginHostCall({
      ...caller,
      method: 'plugin.checkForUpdate',
      params: { url: 'https://example.com/samples/other.git' }
    })
  ).resolves.toMatchObject({ ok: false, code: 'invalid_params' })
  await expect(
    executePluginHostCall({
      ...caller,
      method: 'plugin.requestUpdate',
      params: {
        candidateId: '00000000-0000-4000-8000-000000000001',
        pluginKey: 'samples.other',
        profile: 'other'
      }
    })
  ).resolves.toMatchObject({ ok: false, code: 'invalid_params' })
})

async function writePluginVersion(dir: string, version: string, grows = false): Promise<void> {
  await writeFile(
    join(dir, 'orca-plugin.json'),
    JSON.stringify({
      manifestVersion: 1,
      id: 'demo',
      publisher: 'samples',
      name: 'Demo',
      version,
      pluginApi: 1,
      engines: { orca: '>=1.0.0' },
      contributes: { panels: [{ id: 'panel', entry: 'panel.html', title: 'Panel' }] },
      capabilities: grows ? [{ kind: 'workspace:read' }] : []
    })
  )
  await writeFile(join(dir, 'panel.html'), '<p>Demo</p>')
}

it('leaves the newer predecessor installed when publishing a stale Git update', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-update-cas-'))
  try {
    const pluginsDir = join(root, 'plugins')
    const stagingDir = join(root, 'candidate')
    await mkdir(stagingDir)
    const install = async (
      version: string,
      canReplace?: (previous: PluginLockEntry | undefined) => boolean
    ) => {
      await writePluginVersion(stagingDir, version)
      return installStagedPluginTree({
        pluginsDir,
        stagingDir,
        hostVersion: '1.4.281',
        source: GIT_SOURCE,
        resolvedCommit: '1'.repeat(40),
        identity: { publisher: 'samples' },
        canReplace
      })
    }
    const first = await install('1.0.0')
    if (!first.ok) {
      throw new Error(first.error)
    }
    const newer = await install('3.0.0')
    if (!newer.ok) {
      throw new Error(newer.error)
    }
    expect(
      (await install('2.0.0', (previous) => previous?.contentHash === first.contentHash)).ok
    ).toBe(false)
    let eligible = true
    expect(
      (
        await install('2.0.0', () => {
          const wasEligible = eligible
          eligible = false
          return wasEligible
        })
      ).ok
    ).toBe(false)
    expect((await readPluginLockfile(pluginsDir)).plugins['samples.demo']?.version).toBe('3.0.0')
    const pluginDir = join(pluginsDir, 'samples.demo')
    const versions = (await readdir(pluginDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort()
    expect(versions).toEqual([first.contentHash, newer.contentHash].sort())
    expect((await readdir(join(pluginDir, '.install-provenance'))).sort()).toEqual(
      [first.contentHash, newer.contentHash].map((hash) => `${hash}.json`).sort()
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('binds a Git update to its owner and reviewed commit while access grows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-update-review-'))
  let service: PluginService | undefined
  try {
    const pluginsDir = join(root, 'plugins')
    const stagingDir = join(root, 'candidate')
    await mkdir(stagingDir)
    await writePluginVersion(stagingDir, '1.0.0')
    const installed = await installStagedPluginTree({
      pluginsDir,
      stagingDir,
      hostVersion: '1.4.281',
      source: { ...GIT_SOURCE, ref: 'v1.0.0', refKind: 'tag' },
      resolvedCommit: '1'.repeat(40),
      identity: { publisher: 'samples' }
    })
    if (!installed.ok) {
      throw new Error(installed.error)
    }
    const consents = { 'samples.demo': installed.consentFingerprint }
    const plugins = (service = new PluginService({
      userDataPath: root,
      hostVersion: '1.4.281',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => []
    }))
    await plugins.refresh()
    const projected = await buildPluginList(plugins, await readPluginLockfile(pluginsDir))
    expect(projected.find((entry) => entry.pluginKey === 'samples.demo')?.source).toMatchObject({
      kind: 'git',
      url: 'https://example.com/samples/demo.git',
      ref: 'v1.0.0',
      refKind: 'tag',
      resolvedCommit: '1'.repeat(40)
    })
    let approvalAvailable = true
    const updater = new PluginGitSelfUpdater({
      service: plugins,
      isCurrentWindow: (id) => id === 1 || id === 2,
      approve: async (_key, fingerprint, stillApplies) => {
        if (!approvalAvailable || !stillApplies()) {
          throw new Error('approval no longer applies')
        }
        consents['samples.demo'] = fingerprint
      }
    })
    let head = '2'.repeat(40)
    let version = '1.0.0+build.2'
    let tag = 'v1.0.0+build.2'
    let allowGit = false
    vi.mocked(resolvePluginGitSource).mockImplementation(async ({ url }) => {
      if (!allowGit) {
        throw new Error('ineligible source reached Git')
      }
      return {
        ok: true,
        kind: 'latest-tag',
        url,
        ref: tag,
        commit: head
      }
    })
    let growsAccess = true
    vi.mocked(checkoutPluginGitSource).mockImplementation(async ({ ref, destination }) => {
      await writePluginVersion(destination, version, growsAccess)
      return ref
    })

    const requireSource = { origin: GIT_SOURCE.url, refKind: 'version-tag' as const }
    expect(
      await updater.check('samples.demo', 1, {
        ...requireSource,
        origin: 'https://example.com:444/samples/demo.git'
      })
    ).toEqual({ status: 'source-mismatch', currentVersion: '1.0.0' })
    allowGit = true
    expect(await updater.check('samples.demo', 1, requireSource)).toEqual({
      status: 'up-to-date',
      currentVersion: '1.0.0'
    })
    tag = 'v2.0.0'
    expect(await updater.check('samples.demo', 1, requireSource)).toMatchObject({
      status: 'available',
      version: '1.0.0+build.2'
    })
    version = '2.0.0'
    const candidate = await updater.check('samples.demo', 1, requireSource)
    if (candidate.status !== 'available') {
      throw new Error(`expected an update, got ${candidate.status}`)
    }
    expect(candidate.sourceTags).toEqual({ current: 'v1.0.0', candidate: 'v2.0.0' })
    const reviews: PluginGitUpdateReview[] = []
    const review = (payload: PluginGitUpdateReview): void => {
      reviews.push(payload)
    }
    expect(await updater.request('samples.other', 1, candidate.candidateId, review)).toEqual({
      status: 'changed'
    })
    expect(await updater.check('samples.demo', 2)).toMatchObject({ status: 'available' })
    expect(await updater.request('samples.demo', 2, candidate.candidateId, review)).toEqual({
      status: 'changed'
    })
    expect(await updater.request('samples.demo', 1, candidate.candidateId, review)).toEqual({
      status: 'review-required'
    })
    expect(await updater.request('samples.demo', 1, candidate.candidateId, review)).toEqual({
      status: 'review-required'
    })
    expect(new Set(reviews.map(({ reviewId }) => reviewId)).size).toBe(1)
    allowGit = false
    expect(await updater.check('samples.demo', 1, requireSource)).toEqual({
      status: 'review-required',
      currentVersion: '1.0.0',
      version: '2.0.0',
      sourceTags: { current: 'v1.0.0', candidate: 'v2.0.0' }
    })
    allowGit = true
    expect(plugins.findApprovedPlugin('samples.demo')?.manifest.version).toBe('1.0.0')
    expect(await updater.decide(2, reviews[0]!.reviewId, true)).toEqual({ status: 'changed' })

    head = '3'.repeat(40)
    version = '3.0.0'
    tag = 'v3.0.0'
    expect(await updater.decide(1, reviews[0]!.reviewId, true)).toEqual({ status: 'changed' })
    expect((await readPluginLockfile(pluginsDir)).plugins['samples.demo']?.version).toBe('1.0.0')
    expect(consents['samples.demo']).toBe(installed.consentFingerprint)

    const current = await updater.check('samples.demo', 1)
    if (current.status !== 'available') {
      throw new Error(`expected another update, got ${current.status}`)
    }
    expect(await updater.request('samples.demo', 1, current.candidateId, review)).toEqual({
      status: 'review-required'
    })
    expect(await updater.decide(1, reviews.at(-1)!.reviewId, true)).toEqual({
      status: 'updated',
      version: '3.0.0'
    })
    expect(plugins.findApprovedPlugin('samples.demo')?.manifest.version).toBe('3.0.0')
    expect(await updater.check('samples.demo', 1, requireSource)).toEqual({
      status: 'up-to-date',
      currentVersion: '3.0.0',
      lastUpdate: 'updated'
    })

    head = '4'.repeat(40)
    version = '3.1.0'
    tag = 'v3.1.0'
    growsAccess = false
    const checking = updater.check('samples.demo', 1)
    expect(await updater.check('samples.demo', 1)).toEqual({ status: 'busy' })
    const sameAccess = await checking
    if (sameAccess.status !== 'available') {
      throw new Error(`expected a same-access update, got ${sameAccess.status}`)
    }
    expect(await updater.request('samples.demo', 1, sameAccess.candidateId, review)).toEqual({
      status: 'updated',
      version: '3.1.0'
    })
    expect(reviews).toHaveLength(3)
    expect(plugins.findApprovedPlugin('samples.demo')?.manifest.version).toBe('3.1.0')

    head = '5'.repeat(40)
    version = '3.2.0'
    tag = 'v3.2.0'
    growsAccess = true
    approvalAvailable = false
    const reviewable = await updater.check('samples.demo', 1)
    if (reviewable.status !== 'available') {
      throw new Error(`expected another update, got ${reviewable.status}`)
    }
    expect(await updater.request('samples.demo', 1, reviewable.candidateId, review)).toEqual({
      status: 'review-required'
    })
    const reviewId = reviews.at(-1)!.reviewId
    const checkingReview = updater.check('samples.demo', 1)
    expect(await updater.decide(1, reviewId, true)).toEqual({ status: 'busy' })
    expect((await checkingReview).status).toBe('review-required')
    expect(await updater.decide(1, reviewId, true)).toEqual({
      status: 'updated',
      version: '3.2.0',
      needsReview: true
    })
    expect((await readPluginLockfile(pluginsDir)).plugins['samples.demo']?.version).toBe('3.2.0')
    expect(plugins.findApprovedPlugin('samples.demo')).toBeNull()
  } finally {
    await service?.dispose()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps Git update results, reviews and tickets tied to the install and ticket they came from', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-update-races-'))
  const realNow = Date.now.bind(Date)
  let elapsed = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed)
  let service: PluginService | undefined
  try {
    const pluginsDir = join(root, 'plugins')
    const stagingDir = join(root, 'candidate')
    await mkdir(stagingDir)
    const consents: Record<string, string> = {}
    let commit = 1
    const installDirectly = async (version: string) => {
      await writePluginVersion(stagingDir, version)
      const result = await installStagedPluginTree({
        pluginsDir,
        stagingDir,
        hostVersion: '1.4.281',
        source: { ...GIT_SOURCE, ref: 'v1.0.0', refKind: 'tag' },
        resolvedCommit: String(commit++).repeat(40),
        identity: { publisher: 'samples' }
      })
      if (!result.ok) {
        throw new Error(result.error)
      }
      consents['samples.demo'] = result.consentFingerprint
      await service?.refresh()
    }
    await installDirectly('1.0.0')
    const plugins = (service = new PluginService({
      userDataPath: root,
      hostVersion: '1.4.281',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => []
    }))
    await plugins.refresh()
    const updater = new PluginGitSelfUpdater({
      service: plugins,
      isCurrentWindow: (id) => id === 1,
      approve: async (_key, fingerprint) => {
        consents['samples.demo'] = fingerprint
      }
    })
    let head = '1'.repeat(40)
    let version = '1.0.0'
    let duringResolve: (() => Promise<void>) | undefined
    vi.mocked(resolvePluginGitSource).mockImplementation(async ({ url }) => {
      const replace = duringResolve
      duringResolve = undefined
      await replace?.()
      return { ok: true, kind: 'latest-tag', url, ref: `v${version}`, commit: head }
    })
    vi.mocked(checkoutPluginGitSource).mockImplementation(async ({ ref, destination }) => {
      await writePluginVersion(destination, version, true)
      return ref
    })
    const reviews: PluginGitUpdateReview[] = []
    const review = (payload: PluginGitUpdateReview): void => {
      reviews.push(payload)
    }

    // Replaced by Settings while Git runs: no answer about the replaced version.
    duringResolve = () => installDirectly('1.5.0')
    expect(await updater.check('samples.demo', 1)).toEqual({ status: 'busy' })
    head = String(commit - 1).repeat(40)
    expect(await updater.check('samples.demo', 1)).toEqual({
      status: 'up-to-date',
      currentVersion: '1.5.0'
    })

    // A held review whose predecessor was replaced does not block the replacement's update.
    head = '7'.repeat(40)
    version = '2.0.0'
    const first = await updater.check('samples.demo', 1)
    if (first.status !== 'available') {
      throw new Error(`expected an update, got ${first.status}`)
    }
    expect(await updater.request('samples.demo', 1, first.candidateId, review)).toEqual({
      status: 'review-required'
    })
    await installDirectly('1.6.0')
    const fresh = await updater.check('samples.demo', 1)
    if (fresh.status !== 'available') {
      throw new Error(`expected an update, got ${fresh.status}`)
    }
    expect(await updater.request('samples.demo', 1, fresh.candidateId, review)).toEqual({
      status: 'review-required'
    })
    expect(reviews).toHaveLength(2)
    expect(await updater.decide(1, reviews[0]!.reviewId, true)).toEqual({ status: 'changed' })

    // Deciding an expired review leaves the ticket a later check issued.
    elapsed += 11 * 60_000
    const later = await updater.check('samples.demo', 1)
    if (later.status !== 'available') {
      throw new Error(`expected an update, got ${later.status}`)
    }
    expect(await updater.decide(1, reviews[1]!.reviewId, true)).toEqual({ status: 'changed' })
    expect(await updater.request('samples.demo', 1, later.candidateId, review)).toEqual({
      status: 'review-required'
    })
    expect(await updater.decide(1, reviews[2]!.reviewId, false)).toEqual({ status: 'cancelled' })

    expect(await updater.request('samples.demo', 1, later.candidateId, review)).toEqual({
      status: 'review-required'
    })
    expect(await updater.decide(1, reviews[2]!.reviewId, true)).toEqual({ status: 'changed' })
    expect(await updater.decide(1, reviews[3]!.reviewId, false)).toEqual({ status: 'cancelled' })

    // A held review that expires during the predecessor check is not reopened.
    const reopening = await updater.check('samples.demo', 1)
    if (reopening.status !== 'available') {
      throw new Error(`expected an update, got ${reopening.status}`)
    }
    expect(await updater.request('samples.demo', 1, reopening.candidateId, review)).toEqual({
      status: 'review-required'
    })
    vi.spyOn(plugins, 'findApprovedPlugin').mockImplementationOnce((...args) => {
      elapsed += 11 * 60_000
      return plugins.findApprovedPlugin(...args)
    })
    expect(await updater.request('samples.demo', 1, reopening.candidateId, review)).toEqual({
      status: 'changed'
    })
    expect(reviews).toHaveLength(5)

    // A ticket that expires while the review is prepared opens no review.
    const expiring = await updater.check('samples.demo', 1)
    if (expiring.status !== 'available') {
      throw new Error(`expected an update, got ${expiring.status}`)
    }
    const readGrowth = vi.mocked(readPreviewAccessGrowth).getMockImplementation()!
    vi.mocked(readPreviewAccessGrowth).mockImplementationOnce(async (...args) => {
      elapsed += 11 * 60_000
      return readGrowth(...args)
    })
    expect(await updater.request('samples.demo', 1, expiring.candidateId, review)).toEqual({
      status: 'changed'
    })
    expect(reviews).toHaveLength(5)

    // A cleanup failure after publishing does not turn the update into an error.
    const stageActual = vi.mocked(stageGitUpdateCandidate).getMockImplementation()!
    const failingCleanup: typeof stageActual = async (...args) => {
      const staged = await stageActual(...args)
      return (
        staged && {
          ...staged,
          dispose: async () => {
            await staged.dispose()
            throw new Error('EBUSY: staging directory in use')
          }
        }
      )
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(stageGitUpdateCandidate).mockImplementationOnce(failingCleanup)
    const final = await updater.check('samples.demo', 1)
    if (final.status !== 'available') {
      throw new Error(`expected an update, got ${final.status}`)
    }
    vi.mocked(stageGitUpdateCandidate).mockImplementationOnce(failingCleanup)
    expect(await updater.request('samples.demo', 1, final.candidateId, review)).toEqual({
      status: 'review-required'
    })
    vi.mocked(stageGitUpdateCandidate).mockImplementationOnce(failingCleanup)
    expect(await updater.decide(1, reviews.at(-1)!.reviewId, true)).toEqual({
      status: 'updated',
      version: '2.0.0'
    })
    expect(warn).toHaveBeenCalled()
    expect(plugins.findApprovedPlugin('samples.demo')?.manifest.version).toBe('2.0.0')
  } finally {
    await service?.dispose()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  }
})
