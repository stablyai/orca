import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { ArtifactPublisher } from './artifact-publisher'

it.each(['share', 'publish'] as const)(
  '%s only replays an identical public bundle after an ambiguous failure',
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
      const send = (content: string, key: string) =>
        new ArtifactPublisher(path)[operation](
          { sourceKey: '/page.html', fileName: 'page.html', contentType: 'text/html', content },
          'token',
          apiOrigin,
          auth,
          key
        )
      await expect(send('old', 'first')).rejects.toThrow('connection lost')
      await expect(send('revised', 'second')).rejects.toThrow('connection lost')
      await expect(send('revised', 'third')).rejects.toThrow('connection lost')
      expect(sent).toEqual([
        ['first', 'old'],
        ['second', 'revised'],
        ['second', 'revised']
      ])
    } finally {
      setMainHttpClient(null)
      await rm(path, { recursive: true, force: true })
    }
  }
)
