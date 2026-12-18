import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getArtifactCreateIntent } from './artifact-create-intent-store'
import { ArtifactPublisher } from './artifact-publisher'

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
