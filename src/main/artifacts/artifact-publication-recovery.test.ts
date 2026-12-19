import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mainSessionFetch } from '../network/main-session-fetch'
import { ArtifactPublisher } from './artifact-publisher'
import { artifactPublicationScopeKey } from './artifact-publication-expectation'
import { getArtifactShareRecord, saveArtifactShareRecord } from './artifact-share-record-store'
import {
  getArtifactCreateIntent,
  getOrCreateArtifactCreateIntent
} from './artifact-create-intent-store'

vi.mock('../network/main-session-fetch', () => ({ mainSessionFetch: vi.fn() }))

const request = {
  sourceKey: 'report.md',
  content: '# Approved copy',
  contentType: 'text/markdown',
  fileName: 'report.md',
  expectedShareUrl: 'https://share.example/a/report'
} as const
const auth = {
  profileId: 'local-profile',
  scope: {
    cloudUserId: 'user',
    cloudProfileId: 'cloud-profile',
    cloudOrganizationId: 'org',
    apiOrigin: 'https://share.example'
  },
  assertCurrent: () => {},
  assertCanSend: () => {},
  rateLimitReplay: { claim: () => false, assertCanReplay: () => {} }
}
let directory = ''
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-artifact-recovery-'))
  await saveArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    {
      ...auth.scope,
      createIdempotencyKey: 'original-create',
      slug: 'report',
      editToken: 'synthetic',
      shareUrl: request.expectedShareUrl,
      expiresAt: '2099-01-01T00:00:00.000Z'
    },
    auth.assertCurrent
  )
  vi.mocked(mainSessionFetch).mockReset()
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('removes a deleted publication without implicitly recreating it', async () => {
  vi.mocked(mainSessionFetch).mockResolvedValue(new Response('{}', { status: 404 }))
  await expect(
    new ArtifactPublisher(directory).publish(
      request,
      'synthetic',
      auth.scope.apiOrigin,
      auth,
      'create-request'
    )
  ).rejects.toThrow('artifact_publication_changed')
  expect(
    await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope)
  ).toBeNull()
})

it('recovers a persisted create and clears its intent after the link was already saved', async () => {
  await getOrCreateArtifactCreateIntent(
    auth.profileId,
    directory,
    request.sourceKey,
    auth.scope,
    'original-create',
    { content: request.content, contentType: request.contentType, fileName: request.fileName },
    auth.assertCurrent
  )
  vi.mocked(mainSessionFetch).mockResolvedValue(
    new Response(
      JSON.stringify({
        artifact: { slug: 'report', expiresAt: '2099-01-01T00:00:00.000Z' },
        shareUrl: request.expectedShareUrl,
        editToken: 'synthetic'
      }),
      { status: 200 }
    )
  )
  const result = await new ArtifactPublisher(directory).publish(
    request,
    'synthetic',
    auth.scope.apiOrigin,
    auth,
    'later-request'
  )
  expect(result.change).toBe('updated')
  expect(result.item.shareUrl).toBe('https://share.example/a/report')
  expect(
    await getArtifactCreateIntent(auth.profileId, directory, request.sourceKey, auth.scope)
  ).toBeNull()
  expect(
    (await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope))
      ?.shareUrl
  ).toBe('https://share.example/a/report')
})

it('keeps a conditional update on its approved copy while a different create is pending', async () => {
  await getOrCreateArtifactCreateIntent(
    auth.profileId,
    directory,
    request.sourceKey,
    auth.scope,
    'different-create',
    { content: '# Another copy', contentType: request.contentType, fileName: request.fileName },
    auth.assertCurrent
  )
  vi.mocked(mainSessionFetch).mockImplementation(async (input) => {
    const original = String(input).endsWith('/report')
    return new Response(
      JSON.stringify({
        artifact: { slug: original ? 'report' : 'other', expiresAt: '2099-01-01T00:00:00.000Z' },
        shareUrl: original ? request.expectedShareUrl : 'https://share.example/a/other',
        editToken: 'other-secret'
      }),
      { status: 200 }
    )
  })
  const result = await new ArtifactPublisher(directory).publish(
    request,
    'synthetic',
    auth.scope.apiOrigin,
    auth,
    'conditional-update'
  )
  expect(result.change).toBe('updated')
  expect(result.item.shareUrl).toBe('https://share.example/a/report')
  expect(
    (await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope))
      ?.editToken
  ).toBe('synthetic')
  expect(
    (await getArtifactCreateIntent(auth.profileId, directory, request.sourceKey, auth.scope))
      ?.idempotencyKey
  ).toBe('different-create')
})

it('persists the create identity with the new publication record', async () => {
  vi.mocked(mainSessionFetch).mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          artifact: { slug: 'created', expiresAt: '2099-01-01T00:00:00.000Z' },
          shareUrl: 'https://share.example/a/created',
          editToken: 'created-secret'
        }),
        { status: 200 }
      )
  )
  await new ArtifactPublisher(directory).publish(
    { ...request, sourceKey: 'new.md', expectedShareUrl: null },
    'synthetic',
    auth.scope.apiOrigin,
    auth,
    'new-create'
  )
  expect(
    (await getArtifactShareRecord(auth.profileId, directory, 'new.md', auth.scope))
      ?.createIdempotencyKey
  ).toBe('new-create')
})

it('clears a completed create journal when its linked publication was deleted', async () => {
  await getOrCreateArtifactCreateIntent(
    auth.profileId,
    directory,
    request.sourceKey,
    auth.scope,
    'original-create',
    { content: request.content, contentType: request.contentType, fileName: request.fileName },
    auth.assertCurrent
  )
  vi.mocked(mainSessionFetch).mockImplementation(async () => new Response('{}', { status: 404 }))
  await expect(
    new ArtifactPublisher(directory).publish(
      request,
      'synthetic',
      auth.scope.apiOrigin,
      auth,
      'later-request'
    )
  ).rejects.toThrow('artifact_publication_changed')
  expect(
    await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope)
  ).toBeNull()
  expect(
    await getArtifactCreateIntent(auth.profileId, directory, request.sourceKey, auth.scope)
  ).toBeNull()
})

it.each(['share', 'publish'] as const)(
  'preserves legacy %s recovery beside an organization-less mapping',
  async (method) => {
    const legacySource = 'legacy.md'
    await saveArtifactShareRecord(
      auth.profileId,
      directory,
      legacySource,
      {
        ...auth.scope,
        cloudOrganizationId: undefined,
        slug: 'legacy',
        editToken: 'legacy-secret',
        shareUrl: 'https://share.example/a/legacy',
        expiresAt: '2099-01-01T00:00:00.000Z'
      },
      auth.assertCurrent
    )
    await getOrCreateArtifactCreateIntent(
      auth.profileId,
      directory,
      legacySource,
      auth.scope,
      'another-create',
      { content: request.content, contentType: request.contentType, fileName: request.fileName },
      auth.assertCurrent
    )
    await expect(
      new ArtifactPublisher(directory).publish(
        {
          ...request,
          sourceKey: legacySource,
          expectedScopeKey: artifactPublicationScopeKey(auth),
          expectedShareUrl: 'https://share.example/a/legacy'
        },
        'synthetic',
        auth.scope.apiOrigin,
        auth,
        'phone-request'
      )
    ).rejects.toThrow('artifact_publication_conflict')
    vi.mocked(mainSessionFetch).mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            artifact: { slug: 'recovered', expiresAt: '2099-01-01T00:00:00.000Z' },
            shareUrl: 'https://share.example/a/recovered',
            editToken: 'recovered-secret'
          }),
          { status: 200 }
        )
    )
    const desktopRequest = {
      sourceKey: legacySource,
      content: request.content,
      contentType: request.contentType,
      fileName: request.fileName
    }
    const publisher = new ArtifactPublisher(directory)
    const result =
      method === 'share'
        ? await publisher.share(
            desktopRequest,
            'synthetic',
            auth.scope.apiOrigin,
            auth,
            'desktop-request'
          )
        : (
            await publisher.publish(
              desktopRequest,
              'synthetic',
              auth.scope.apiOrigin,
              auth,
              'desktop-request'
            )
          ).item
    expect(result.shareUrl).toBe('https://share.example/a/recovered')
    expect(
      (await getArtifactShareRecord(auth.profileId, directory, legacySource, auth.scope))?.editToken
    ).toBe('recovered-secret')
    expect(
      await getArtifactCreateIntent(auth.profileId, directory, legacySource, auth.scope)
    ).toBeNull()
  }
)

it.each(['share', 'publish'] as const)(
  'does not replay a pending phone snapshot for different desktop %s content',
  async (operation) => {
    const original = {
      ...request,
      sourceKey: 'phone.md',
      expectedShareUrl: null,
      expectedScopeKey: artifactPublicationScopeKey(auth)
    }
    const publisher = new ArtifactPublisher(directory)
    vi.mocked(mainSessionFetch).mockRejectedValueOnce(new Error('connection_lost'))
    await expect(
      publisher.publish(original, 'synthetic', auth.scope.apiOrigin, auth, 'phone-create')
    ).rejects.toThrow('connection_lost')
    const pending = await getArtifactCreateIntent(
      auth.profileId,
      directory,
      original.sourceKey,
      auth.scope
    )
    expect(pending?.requireMatchingBody).toBe(true)
    vi.mocked(mainSessionFetch).mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body))
      return new Response(
        JSON.stringify({
          artifact: { slug: 'phone', expiresAt: '2099-01-01T00:00:00.000Z', content: body.content },
          shareUrl: 'https://share.example/a/phone',
          editToken: 'recovered-secret'
        }),
        { status: 200 }
      )
    })
    await expect(
      publisher[operation](
        {
          sourceKey: original.sourceKey,
          content: '# New desktop copy',
          contentType: 'text/markdown',
          fileName: 'phone.md'
        },
        'synthetic',
        auth.scope.apiOrigin,
        auth,
        'desktop-create'
      )
    ).rejects.toThrow('previous document publication is awaiting recovery')
    expect(
      await getArtifactShareRecord(auth.profileId, directory, original.sourceKey, auth.scope)
    ).toBeNull()
    expect(
      (await getArtifactCreateIntent(auth.profileId, directory, original.sourceKey, auth.scope))
        ?.body.content
    ).toBe('# Approved copy')
    await publisher[operation](
      {
        sourceKey: original.sourceKey,
        content: original.content,
        contentType: original.contentType,
        fileName: original.fileName
      },
      'synthetic',
      auth.scope.apiOrigin,
      auth,
      'recover-create'
    )
    expect(
      (await getArtifactShareRecord(auth.profileId, directory, original.sourceKey, auth.scope))
        ?.editToken
    ).toBe('recovered-secret')
    expect(
      await getArtifactCreateIntent(auth.profileId, directory, original.sourceKey, auth.scope)
    ).toBeNull()
  }
)
