import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getArtifactCreateIntent } from './artifact-create-intent-store'
import { ArtifactPublisher } from './artifact-publisher'
import { getArtifactShareRecord } from './artifact-share-record-store'
import type { ArtifactWriteRequest } from '../../shared/artifacts/artifacts'

const apiOrigin = 'https://api.example'
const auth = {
  profileId: 'local-profile',
  scope: {
    cloudUserId: 'user',
    cloudProfileId: 'profile',
    cloudOrganizationId: 'org',
    apiOrigin
  },
  assertCurrent: () => {},
  assertCanSend: () => {},
  rateLimitReplay: { claim: () => false, assertCanReplay: () => {} }
}

const sourceKey = '/page.html'
const request = { sourceKey, fileName: 'page.html', contentType: 'text/html' as const }

it.each(['share', 'publish'] as const)(
  '%s keeps an uncertain create until its exact revision is explicitly confirmed',
  async (operation) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-share-recovery-'))
    const sent: string[][] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (_url, init) => {
        sent.push([
          new Headers(init?.headers).get('idempotency-key') ?? '',
          JSON.parse(String(init?.body)).content
        ])
        throw new Error('connection lost')
      }
    })
    try {
      const send = (content: string, key: string, discardPendingCreate?: string) =>
        new ArtifactPublisher(path)[operation](
          {
            sourceKey: '/page.html',
            fileName: 'page.html',
            contentType: 'text/html',
            content,
            discardPendingCreate
          },
          'token',
          apiOrigin,
          auth,
          { idempotencyKey: key }
        )
      await expect(send('old', 'first')).rejects.toThrow('connection lost')
      const refusal = await send('revised', 'second').catch((error: unknown) => error)
      expect(refusal).toMatchObject({
        code: 'artifact_recovery_required',
        data: expect.any(String)
      })
      if (!(refusal instanceof Error) || !('data' in refusal) || typeof refusal.data !== 'string') {
        throw new Error('Expected a recovery confirmation')
      }
      await expect(send('another edit', 'third', refusal.data)).rejects.toMatchObject({
        code: 'artifact_recovery_required'
      })
      const pending = await getArtifactCreateIntent(auth.profileId, path, '/page.html', auth.scope)
      expect(pending?.idempotencyKey).toBe('first')
      expect(sent).toEqual([['first', 'old']])
      await expect(send('revised', 'fourth', refusal.data)).rejects.toThrow('connection lost')
      await expect(send('revised', 'fifth')).rejects.toThrow('connection lost')
      await expect(send('another edit', 'sixth', refusal.data)).rejects.toMatchObject({
        code: 'artifact_recovery_required'
      })
      expect(sent).toEqual([
        ['first', 'old'],
        ['fourth', 'revised'],
        ['fourth', 'revised']
      ])
    } finally {
      setMainHttpClient(null)
      await rm(path, { recursive: true, force: true })
    }
  }
)

it.each(['share', 'publish'] as const)(
  '%s recovers the saved snapshot on explicit consent and refuses a late discard',
  async (operation) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-share-recover-'))
    const original = { ...request, content: '<img src="data:image/png;base64,AQ==">' }
    const revised = { ...request, content: '<img src="lost.png">' }
    const sent: unknown[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers)
        const body = JSON.parse(String(init?.body))
        if (init?.method === 'PUT') {
          sent.push([String(url), headers.get('x-orca-edit-token'), body])
          if (sent.length === 3) {
            return new Response(null, { status: 401 })
          }
        } else {
          sent.push([headers.get('idempotency-key'), body])
        }
        if (sent.length === 1) {
          throw new Error('lost response')
        }
        return Response.json({
          artifact: { slug: 'original', expiresAt: '2099-01-01T00:00:00.000Z' },
          editToken: 'secret',
          shareUrl: 'https://example.org/original'
        })
      }
    })
    try {
      const publisher = new ArtifactPublisher(path)
      const send = (body: ArtifactWriteRequest, key: string) =>
        publisher[operation](body, 'token', apiOrigin, auth, { idempotencyKey: key })
      await expect(send(original, 'first')).rejects.toThrow('lost response')
      const error = await send(revised, 'second').catch((e: unknown) => e)
      if (!(error instanceof Error) || !('data' in error) || typeof error.data !== 'string') {
        throw new Error('Expected a recovery confirmation')
      }
      const recovery = { ...revised, recoverPendingCreate: error.data }
      const other = operation === 'share' ? 'publish' : 'share'
      await expect(
        publisher[other](recovery, 'token', apiOrigin, auth, { idempotencyKey: 'wrong-action' })
      ).rejects.toMatchObject({ code: 'artifact_recovery_required' })
      const attempt = { idempotencyKey: 'recover' }
      if (operation === 'share') {
        await expect(
          publisher.share(recovery, 'expired', apiOrigin, auth, attempt)
        ).rejects.toMatchObject({ statusCode: 401 })
      }
      await publisher[operation](recovery, 'fresh', apiOrigin, auth, attempt)
      expect(await getArtifactCreateIntent(auth.profileId, path, sourceKey, auth.scope)).toBeNull()
      await expect(
        send({ ...revised, discardPendingCreate: error.data }, 'stale')
      ).rejects.toMatchObject({ code: 'artifact_recovery_required' })
      await expect(
        send({ ...revised, recoverPendingCreate: error.data }, 'late')
      ).rejects.toMatchObject({ code: 'artifact_recovery_required' })
      const record = await getArtifactShareRecord(auth.profileId, path, sourceKey, auth.scope)
      expect(record?.slug).toBe('original')
      const saved = { content: original.content, contentType: 'text/html', fileName: 'page.html' }
      const update = [
        `${apiOrigin}/v1/artifacts/original`,
        'secret',
        { ...saved, content: revised.content }
      ]
      expect(sent).toEqual([
        ['first', saved],
        ['first', saved],
        ...(operation === 'share' ? [update, update] : [])
      ])
    } finally {
      setMainHttpClient(null)
      await rm(path, { recursive: true, force: true })
    }
  }
)

it.each(['share', 'publish'] as const)(
  '%s retains discard consent only for the internal 401 retry',
  async (action) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-discard-retry-'))
    const publisher = new ArtifactPublisher(path)
    const sent: unknown[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (_url, init) => {
        sent.push([
          new Headers(init?.headers).get('idempotency-key'),
          JSON.parse(String(init?.body)).content
        ])
        if (sent.length === 1) {
          throw new Error('lost response')
        }
        if (sent.length === 2) {
          return new Response(null, { status: 401 })
        }
        return Response.json({
          artifact: { slug: 'new', expiresAt: '2099-01-01T00:00:00.000Z' },
          editToken: 'secret',
          shareUrl: 'https://example.org/new'
        })
      }
    })
    try {
      const revised = { ...request, content: 'revised' }
      await expect(
        publisher[action]({ ...request, content: 'old' }, 'token', apiOrigin, auth, {
          idempotencyKey: 'first'
        })
      ).rejects.toThrow('lost response')
      const error = await publisher[action](revised, 'token', apiOrigin, auth, {
        idempotencyKey: 'second'
      }).catch((e: unknown) => e)
      if (!(error instanceof Error) || !('data' in error) || typeof error.data !== 'string') {
        throw new Error('Expected a recovery confirmation')
      }
      const confirmed = { ...revised, discardPendingCreate: error.data }
      const attempt = { idempotencyKey: 'replacement' }
      await expect(
        publisher[action](confirmed, 'expired', apiOrigin, auth, attempt)
      ).rejects.toMatchObject({ statusCode: 401 })
      await expect(
        publisher[action](confirmed, 'token', apiOrigin, auth, { idempotencyKey: 'other' })
      ).rejects.toMatchObject({ code: 'artifact_recovery_required' })
      await publisher[action](confirmed, 'fresh', apiOrigin, auth, attempt)
      expect(sent).toEqual([
        ['first', 'old'],
        ['replacement', 'revised'],
        ['replacement', 'revised']
      ])
      expect(await getArtifactCreateIntent(auth.profileId, path, sourceKey, auth.scope)).toBeNull()
    } finally {
      setMainHttpClient(null)
      await rm(path, { recursive: true, force: true })
    }
  }
)

it('only updates the recovered link while it is current and never creates a fallback', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-recovered-target-'))
  const publisher = new ArtifactPublisher(path)
  const sent: string[] = []
  const revision = { ...request, content: 'reviewed', recoveredSlug: 'original' }
  const publish = () =>
    publisher.publish(revision, 'token', apiOrigin, auth, { idempotencyKey: 'follow-up' })
  const share = (slug: string) =>
    publisher.share({ ...request, content: slug }, 'token', apiOrigin, auth, {
      idempotencyKey: slug
    })
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers)
      const slug = headers.get('idempotency-key') ?? 'original'
      const body = JSON.parse(String(init?.body))
      expect(body).not.toHaveProperty('recoveredSlug')
      sent.push(
        [
          init?.method,
          String(url).split('/').at(-1),
          headers.get('x-orca-edit-token') ?? slug
        ].join(' ')
      )
      if (init?.method === 'PUT' && sent.length === 3) {
        return new Response(null, { status: 404 })
      }
      return Response.json({
        artifact: { slug, expiresAt: '2099-01-01T00:00:00.000Z' },
        ...(init?.method === 'POST' ? { editToken: `${slug}-token` } : {}),
        shareUrl: `https://example.org/${slug}`
      })
    }
  })
  try {
    const stale = { code: 'artifact_recovery_required' }
    await share('original')
    await expect(publish()).resolves.toMatchObject({ change: 'updated' })
    await expect(publish()).rejects.toMatchObject(stale)
    await expect(publish()).rejects.toMatchObject(stale)
    await Promise.all([share('replacement'), expect(publish()).rejects.toMatchObject(stale)])
    expect(sent).toEqual([
      'POST artifacts original',
      'PUT original original-token',
      'PUT original original-token',
      'POST artifacts replacement'
    ])
  } finally {
    setMainHttpClient(null)
    await rm(path, { recursive: true, force: true })
  }
})
