import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getArtifactCreateIntent } from './artifact-create-intent-store'
import { ArtifactPublisher } from './artifact-publisher'
import { getArtifactShareRecord } from './artifact-share-record-store'
import type { ArtifactWriteRequest } from '../../shared/artifacts/artifacts'

it.each(['share', 'publish'] as const)(
  '%s keeps an uncertain create until its exact revision is explicitly confirmed',
  async (operation) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-share-recovery-'))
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
          key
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
    const original = { ...request, content: '<img src="data:image/png;base64,AQ==">' }
    const revised = { ...request, content: '<img src="lost.png">' }
    const sent: unknown[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (_url, init) => {
        sent.push([
          new Headers(init?.headers).get('idempotency-key'),
          JSON.parse(String(init?.body))
        ])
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
      const send = (body: ArtifactWriteRequest, key: string) =>
        new ArtifactPublisher(path)[operation](body, 'token', apiOrigin, auth, key)
      await expect(send(original, 'first')).rejects.toThrow('lost response')
      const error = await send(revised, 'second').catch((e: unknown) => e)
      if (!(error instanceof Error) || !('data' in error) || typeof error.data !== 'string') {
        throw new Error('Expected a recovery confirmation')
      }
      await send({ ...revised, recoverPendingCreate: error.data }, 'recover')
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
      expect(sent).toEqual([
        ['first', saved],
        ['first', saved]
      ])
    } finally {
      setMainHttpClient(null)
      await rm(path, { recursive: true, force: true })
    }
  }
)
