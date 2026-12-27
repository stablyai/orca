import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ArtifactCloudService } from './artifact-cloud-service'
import { clearArtifactShareRecords, saveArtifactShareRecord } from './artifact-share-record-store'

const { send, scope } = vi.hoisted(() => ({
  send: vi.fn(),
  scope: {
    cloudUserId: 'user',
    cloudProfileId: 'profile',
    cloudOrganizationId: 'org',
    apiOrigin: 'https://example.invalid'
  }
}))
vi.mock('../network/main-session-fetch', () => ({ mainSessionFetch: send }))
vi.mock('../orca-profiles/profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({ profile: { id: 'local' } })
}))
vi.mock('../orca-profiles/cloud-auth/profile-artifact-cloud-cleanup', () => ({
  prepareArtifactCloudUse() {}
}))
vi.mock('../orca-profiles/cloud-auth/profile-cloud-auth-config', () => ({
  getOrcaCloudAuthConfig: () => ({ configured: true, config: {} })
}))
vi.mock('../orca-profiles/cloud-session/profile-cloud-session-refresh', () => ({
  runWithFreshOrcaCloudSession: async (
    _config: unknown,
    _active: unknown,
    _path: string,
    run: (session: { accessToken: string }) => Promise<unknown>
  ) => ({ status: 'ok', value: await run({ accessToken: 'test' }) })
}))
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  isTeamFeatureBlocked: () => false
}))
vi.mock('./artifact-cloud-config', () => ({ resolveArtifactCloudApiUrl: () => scope.apiOrigin }))
vi.mock('./artifact-cloud-auth-context', () => ({
  createArtifactRateLimitAllowance: () => ({}),
  storedSessionAuthContext: () => ({
    profileId: 'local',
    scope,
    assertCurrent() {},
    assertCanSend() {},
    rateLimitReplay: { claim: () => true, assertCanReplay() {} }
  })
}))

let directory: string
let path: string
const target = { slug: 'first', shareUrl: 'https://example.invalid/a/first' }
const save = (slug: string) =>
  saveArtifactShareRecord(
    'local',
    directory,
    path,
    {
      ...scope,
      slug,
      shareUrl: `https://example.invalid/a/${slug}`,
      editToken: 'test'
    },
    () => {}
  )
const authorize = async (file: string) => file
const service = () => new ArtifactCloudService(directory, () => true, undefined, authorize)

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-row-update-'))
  path = join(directory, 'report.html')
  await writeFile(path, '<p>saved</p>')
  await save(target.slug)
})
afterEach(async () => {
  send.mockReset()
  await rm(directory, { recursive: true, force: true })
})

async function lookup(cloud: ArtifactCloudService) {
  const result = await cloud.resolveUpdateSource(target)
  if (result.status !== 'ok' || !result.value) {
    throw new Error('Expected an authorized local source')
  }
  return result.value
}

it('updates the confirmed URL with saved bytes and never creates a replacement on 404', async () => {
  const cloud = service()
  const source = await lookup(cloud)
  send.mockResolvedValueOnce(
    Response.json({
      artifact: { slug: target.slug, expiresAt: '2099-01-01T00:00:00Z' },
      shareUrl: target.shareUrl
    })
  )
  await cloud.updateSelected(source)
  expect(send).toHaveBeenCalledWith(
    `${scope.apiOrigin}/v1/artifacts/first`,
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({
        content: '<p>saved</p>',
        contentType: 'text/html',
        fileName: 'report.html'
      })
    })
  )
  send.mockResolvedValueOnce(new Response(null, { status: 404 }))
  await expect(cloud.updateSelected(source)).rejects.toThrow()
  expect(send.mock.calls.map(([, options]) => options.method)).toEqual(['PUT', 'PUT'])
})

it('requires a fresh row update after a 429 but keeps ordinary update retries', async () => {
  const cloud = service()
  const source = await lookup(cloud)
  const limited = () => new Response(null, { status: 429, headers: { 'retry-after': '0' } })
  send.mockResolvedValueOnce(limited())
  await expect(cloud.updateSelected(source)).rejects.toMatchObject({
    name: 'ArtifactCloudRateLimitError'
  })
  expect(send).toHaveBeenCalledTimes(1)

  send.mockResolvedValueOnce(limited()).mockResolvedValueOnce(
    Response.json({
      artifact: { slug: target.slug, expiresAt: '2099-01-01T00:00:00Z' },
      shareUrl: target.shareUrl
    })
  )
  await cloud.update({
    sourceKey: path,
    fileName: 'report.html',
    contentType: 'text/html',
    content: '<p>saved</p>'
  })
  expect(send.mock.calls.map(([, options]) => options.method)).toEqual(['PUT', 'PUT', 'PUT'])
})

it.each(['remap', 'replace', 'sign-out', 'revoke'] as const)(
  'refuses a stale confirmation after %s',
  async (change) => {
    let allowed = true
    const cloud = new ArtifactCloudService(
      directory,
      () => true,
      undefined,
      async (file) => {
        if (!allowed) {
          throw new Error('Access revoked')
        }
        return file
      }
    )
    const source = await lookup(cloud)
    if (change === 'remap') {
      await save('second')
    }
    if (change === 'replace') {
      await writeFile(path, 'different content')
    }
    if (change === 'sign-out') {
      clearArtifactShareRecords('local', directory)
      await save(target.slug)
    }
    if (change === 'revoke') {
      allowed = false
    }
    await expect(cloud.updateSelected(source)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  }
)

it('never publishes binary data disguised as an HTML document', async () => {
  const cloud = service()
  await writeFile(path, 'header\0payload')
  const source = await lookup(cloud)
  await expect(cloud.updateSelected(source)).rejects.toThrow('not a text document')
  expect(send).not.toHaveBeenCalled()
})

it('does not disclose the source when the desktop cannot authorize it', async () => {
  const cloud = new ArtifactCloudService(
    directory,
    () => true,
    undefined,
    async () => {
      throw new Error('Outside authorized roots')
    }
  )
  expect(await cloud.resolveUpdateSource(target)).toEqual({ status: 'ok', value: null })
  expect(send).not.toHaveBeenCalled()
})

it('rejects a queued update after the same source has been shared to another URL', async () => {
  const cloud = service()
  const source = await lookup(cloud)
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  send.mockImplementationOnce(() => {
    started.resolve()
    return response.promise
  })
  const first = cloud.updateSelected(source)
  await started.promise
  const queued = cloud.updateSelected(source)
  await save('second')
  response.resolve(
    Response.json({
      artifact: { slug: target.slug, expiresAt: '2099-01-01T00:00:00Z' },
      shareUrl: target.shareUrl
    })
  )
  await first
  await expect(queued).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(1)
})

it('updates a saved Markdown file without using an HTML content type', async () => {
  path = join(directory, 'notes.md')
  await writeFile(path, '# Saved')
  await save('second')
  const cloud = service()
  const second = { slug: 'second', shareUrl: 'https://example.invalid/a/second' }
  const result = await cloud.resolveUpdateSource(second)
  if (result.status !== 'ok' || !result.value) {
    throw new Error('Expected a local Markdown source')
  }
  send.mockResolvedValueOnce(
    Response.json({
      artifact: { slug: second.slug, expiresAt: '2099-01-01T00:00:00Z' },
      shareUrl: second.shareUrl
    })
  )
  await cloud.updateSelected(result.value)
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({
    content: '# Saved',
    contentType: 'text/markdown',
    fileName: 'notes.md'
  })
})

it('checks sharing policy again after waiting for file authorization', async () => {
  let enabled = true
  const cloud = new ArtifactCloudService(
    directory,
    () => enabled,
    undefined,
    async (file) => {
      enabled = false
      return file
    }
  )
  const source = await lookup(cloud)
  enabled = true
  await expect(cloud.updateSelected(source)).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
})

it('does not update a link deleted while waiting for the slug lock', async () => {
  const cloud = service()
  const source = await lookup(cloud)
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  send.mockImplementationOnce(() => {
    started.resolve()
    return response.promise
  })
  const deletion = cloud.delete(target.slug, {})
  await started.promise
  const update = cloud.updateSelected(source)
  response.resolve(new Response(null, { status: 204 }))
  await deletion
  await expect(update).rejects.toThrow()
  expect(send.mock.calls.map(([, options]) => options.method)).toEqual(['DELETE'])
})
