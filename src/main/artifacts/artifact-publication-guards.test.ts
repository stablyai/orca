import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mainSessionFetch } from '../network/main-session-fetch'
import { ArtifactPublisher } from './artifact-publisher'
import {
  getArtifactCreateIntent,
  getOrCreateArtifactCreateIntent
} from './artifact-create-intent-store'
import {
  artifactWriteAuthContext,
  createArtifactRateLimitAllowance
} from './artifact-cloud-auth-context'
import { artifactPublicationScopeKey } from './artifact-publication-expectation'
import { getArtifactShareRecord, saveArtifactShareRecord } from './artifact-share-record-store'
import { artifactRequest } from './artifact-cloud-request'
import {
  assertArtifactSharingAllowed,
  ARTIFACT_SHARING_DISABLED_CODE
} from '../../shared/artifacts/artifact-sharing-gate'

vi.mock('../network/main-session-fetch', () => ({ mainSessionFetch: vi.fn() }))
const auth = {
  profileId: 'local-profile',
  scope: {
    cloudUserId: 'user',
    cloudProfileId: 'cloud-profile',
    cloudOrganizationId: 'org-a',
    apiOrigin: 'https://share.example'
  },
  assertCurrent: () => {},
  assertCanSend: () => {},
  rateLimitReplay: { claim: () => false, assertCanReplay: () => {} }
}
const record = {
  ...auth.scope,
  slug: 'first',
  editToken: 'synthetic',
  shareUrl: 'https://share.example/a/first',
  expiresAt: '2099-01-01T00:00:00.000Z'
}
const request = {
  sourceKey: 'report.md',
  content: '# Approved copy',
  contentType: 'text/markdown',
  fileName: 'report.md'
} as const
let directory = ''
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-publication-guards-'))
  vi.mocked(mainSessionFetch).mockReset()
  vi.mocked(mainSessionFetch).mockImplementation(async () => {
    throw new Error('An unauthorized write crossed the send boundary')
  })
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('refuses a create in another organization while retaining the original control record', async () => {
  await saveArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    record,
    auth.assertCurrent
  )
  const other = { ...auth, scope: { ...auth.scope, cloudOrganizationId: 'org-b' } }
  await expect(
    new ArtifactPublisher(directory).publish(
      {
        ...request,
        expectedScopeKey: artifactPublicationScopeKey(other),
        expectedShareUrl: null
      },
      'synthetic',
      auth.scope.apiOrigin,
      other,
      'create-b'
    )
  ).rejects.toThrow('artifact_publication_conflict')
  expect(
    (await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope))
      ?.shareUrl
  ).toBe('https://share.example/a/first')
})

it('does not replace a different-scope record at the atomic store write', async () => {
  await saveArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    record,
    auth.assertCurrent
  )
  await expect(
    saveArtifactShareRecord(
      auth.profileId,
      directory,
      request.sourceKey,
      {
        ...record,
        cloudOrganizationId: 'org-b',
        slug: 'second',
        shareUrl: 'https://share.example/a/second'
      },
      auth.assertCurrent,
      { requireOwnedScope: true }
    )
  ).rejects.toThrow('artifact_publication_conflict')
  await saveArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    record,
    auth.assertCurrent
  )
  expect(
    (await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope))?.slug
  ).toBe('first')
})

it('requires a verified organization for document publication while preserving legacy link reads', async () => {
  await saveArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    { ...record, cloudOrganizationId: undefined },
    auth.assertCurrent
  )
  expect(
    (await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope))?.slug
  ).toBe('first')
  await expect(
    getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope, {
      requireOwnedScope: true
    })
  ).rejects.toThrow('artifact_publication_conflict')
})

it('backfills a legacy organization only for unconditional desktop Publish', async () => {
  await saveArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    { ...record, cloudOrganizationId: undefined },
    auth.assertCurrent
  )
  await expect(
    new ArtifactPublisher(directory).publish(
      {
        ...request,
        expectedScopeKey: artifactPublicationScopeKey(auth),
        expectedShareUrl: record.shareUrl
      },
      'synthetic',
      auth.scope.apiOrigin,
      auth,
      'phone-update'
    )
  ).rejects.toThrow('artifact_publication_conflict')
  vi.mocked(mainSessionFetch).mockResolvedValue(
    new Response(
      JSON.stringify({
        artifact: { slug: 'first', expiresAt: record.expiresAt },
        shareUrl: record.shareUrl
      }),
      { status: 200 }
    )
  )
  const result = await new ArtifactPublisher(directory).publish(
    request,
    'synthetic',
    auth.scope.apiOrigin,
    auth,
    'legacy-update'
  )
  expect(result.change).toBe('updated')
  const saved = await getArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    auth.scope,
    { requireOwnedScope: true }
  )
  expect(saved?.cloudOrganizationId).toBe('org-a')
  expect(saved?.editToken).toBe('synthetic')
  expect(saved?.shareUrl).toBe('https://share.example/a/first')
})

it('does not expose a saved link after its account is revoked during the disk read', async () => {
  await saveArtifactShareRecord(
    auth.profileId,
    directory,
    request.sourceKey,
    record,
    auth.assertCurrent
  )
  let current = true
  const lookup = getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope, {
    requireOwnedScope: true,
    assertCurrent: () => {
      if (!current) {
        throw new Error('account_changed')
      }
    }
  })
  current = false
  await expect(lookup).rejects.toThrow('account_changed')
})

it('serializes a source slot across organizations in the same local profile', async () => {
  const publisher = new ArtifactPublisher(directory)
  const order: string[] = []
  let entered = () => {}
  let release = () => {}
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const first = publisher.runForSource(request.sourceKey, auth, async () => {
    order.push('first-start')
    entered()
    await gate
    order.push('first-end')
  })
  await started
  const second = publisher.runForSource(
    request.sourceKey,
    {
      ...auth,
      scope: { ...auth.scope, cloudOrganizationId: 'org-b' }
    },
    async () => {
      order.push('second')
    }
  )
  try {
    await publisher.runForSource('other-report.md', auth, async () => {})
    expect(order).toEqual(['first-start'])
  } finally {
    release()
    await Promise.all([first, second])
  }
  expect(order).toEqual(['first-start', 'first-end', 'second'])
})

it.each([false, true])(
  'stops an admitted queued write after publishing is disabled (existing=%s)',
  async (existing) => {
    if (existing) {
      await saveArtifactShareRecord(
        auth.profileId,
        directory,
        request.sourceKey,
        record,
        auth.assertCurrent
      )
    }
    let enabled = true
    const guarded = artifactWriteAuthContext(auth, () =>
      assertArtifactSharingAllowed(() => enabled, null)
    )
    const publisher = new ArtifactPublisher(directory)
    let entered = () => {}
    let release = () => {}
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const blocker = publisher.runForSource(request.sourceKey, auth, async () => {
      entered()
      await gate
    })
    await started
    const operation = publisher.publish(
      {
        ...request,
        expectedScopeKey: artifactPublicationScopeKey(auth),
        expectedShareUrl: existing ? record.shareUrl : null
      },
      'unused',
      'invalid-url',
      guarded,
      'queued-write'
    )
    const refused = expect(operation).rejects.toMatchObject({
      name: 'ArtifactSharingDisabledError',
      code: ARTIFACT_SHARING_DISABLED_CODE
    })
    enabled = false
    release()
    await blocker
    await refused
    expect(
      (await getArtifactShareRecord(auth.profileId, directory, request.sourceKey, auth.scope))
        ?.shareUrl ?? null
    ).toBe(existing ? 'https://share.example/a/first' : null)
  }
)

it.each(['grant', 'caller'] as const)(
  'stops a rate-limit replay after %s revocation',
  async (revocation) => {
    let enabled = true
    const caller = new AbortController()
    const allowance = createArtifactRateLimitAllowance()
    const guarded = artifactWriteAuthContext(
      { ...auth, rateLimitReplay: { claim: allowance.claim, assertCanReplay: () => {} } },
      () => {
        caller.signal.throwIfAborted()
        assertArtifactSharingAllowed(() => enabled, null)
      }
    )
    let first = true
    vi.mocked(mainSessionFetch).mockImplementation(async () => {
      if (!first) {
        throw new Error('An unauthorized replay was sent')
      }
      first = false
      if (revocation === 'caller') {
        caller.abort(new Error('caller_revoked'))
      } else {
        enabled = false
      }
      return new Response('{}', { status: 429, headers: { 'retry-after': '0' } })
    })
    const operation = artifactRequest(auth.scope.apiOrigin, 'synthetic', '/first', {
      method: 'PUT',
      body: { content: 'approved' },
      rateLimitReplay: guarded.rateLimitReplay
    })
    await (revocation === 'caller'
      ? expect(operation).rejects.toThrow('caller_revoked')
      : expect(operation).rejects.toMatchObject({
          name: 'ArtifactSharingDisabledError',
          code: ARTIFACT_SHARING_DISABLED_CODE
        }))
  }
)

it('stops a queued document write when its caller is revoked', async () => {
  const caller = new AbortController()
  const guarded = artifactWriteAuthContext(auth, () => caller.signal.throwIfAborted())
  const publisher = new ArtifactPublisher(directory)
  let entered = () => {}
  let release = () => {}
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const blocker = publisher.runForSource(request.sourceKey, auth, async () => {
    entered()
    await gate
  })
  await started
  const operation = publisher.publish(
    {
      ...request,
      expectedScopeKey: artifactPublicationScopeKey(auth),
      expectedShareUrl: null
    },
    'unused',
    'invalid-url',
    guarded,
    'caller-write'
  )
  const refused = expect(operation).rejects.toThrow('caller_revoked')
  caller.abort(new Error('caller_revoked'))
  release()
  await blocker
  await refused
  expect(
    await getArtifactCreateIntent(auth.profileId, directory, request.sourceKey, auth.scope)
  ).toBeNull()
})

it('removes only its new unsent journal when revocation happens after the durable write', async () => {
  const folder = join(directory, 'profiles', auth.profileId, 'artifact-create-intents')
  const caller = new AbortController()
  const assertCurrent = () => {
    if (existsSync(folder) && readdirSync(folder).some((name) => name.endsWith('.json'))) {
      caller.abort(new Error('caller_revoked'))
    }
    caller.signal.throwIfAborted()
  }
  await expect(
    getOrCreateArtifactCreateIntent(
      auth.profileId,
      directory,
      request.sourceKey,
      auth.scope,
      'unsent-create',
      { content: request.content, contentType: request.contentType, fileName: request.fileName },
      assertCurrent
    )
  ).rejects.toThrow('caller_revoked')
  expect(
    await getArtifactCreateIntent(auth.profileId, directory, request.sourceKey, auth.scope)
  ).toBeNull()
  await getOrCreateArtifactCreateIntent(
    auth.profileId,
    directory,
    request.sourceKey,
    auth.scope,
    'replacement-create',
    { content: '# Replacement', contentType: request.contentType, fileName: request.fileName },
    auth.assertCurrent
  )
  expect(
    (await getArtifactCreateIntent(auth.profileId, directory, request.sourceKey, auth.scope))
      ?.idempotencyKey
  ).toBe('replacement-create')
})
