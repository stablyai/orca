import http from 'node:http'
import type * as NodeDns from 'node:dns'
import type { LookupAddress } from 'node:dns'
import { describe, expect, it, vi } from 'vitest'
import { githubAvatarIcon } from '#shared/repository/appearance/repo-icon'
import type { Repo } from '#shared/repository/repo-types'
import { RepoIconDataUrls } from '../runtime/sidebar-inputs/repo-icons/repo-icon-data-urls'
import { guardedLookup } from './link-preview-address-guard'

const RESOLVED: Record<string, LookupAddress[]> = {
  'rebind.test': [
    { address: '93.184.215.14', family: 4 },
    { address: '10.0.0.5', family: 4 }
  ],
  'mapped.test': [{ address: '::ffff:169.254.169.254', family: 6 }]
}

vi.mock('node:dns', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeDns>()
  return {
    ...actual,
    lookup: (
      hostname: string,
      _options: unknown,
      callback: (error: Error | null, addresses: LookupAddress[]) => void
    ) => callback(null, RESOLVED[hostname] ?? [])
  }
})

describe('guardedLookup', () => {
  it.each(['rebind.test', 'mapped.test'])(
    'refuses the connection when %s resolves to an internal address',
    async (host) => {
      const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
        http
          .get({ host, port: 80, agent: false, lookup: guardedLookup }, () => {})
          .on('error', resolve)
      })
      expect(error.code).toBe('ERR_LINK_PREVIEW_BLOCKED_ADDRESS')
    }
  )
})

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

const makeRepo = (id: string, repoIcon: Repo['repoIcon']): Repo => ({
  id,
  path: `/projects/${id}`,
  displayName: id,
  badgeColor: '#737373',
  addedAt: 1,
  repoIcon
})

describe('RepoIconDataUrls host allowlist', () => {
  it('skips GHES avatars and allows github.com redirects to default-port CDN hosts', async () => {
    const ghesRepo = makeRepo(
      'ghes',
      githubAvatarIcon({ owner: 'acme', repo: 'app', host: 'ghe.corp.example' })
    )
    const publicRepo = makeRepo('pub', githubAvatarIcon({ owner: 'octocat', repo: 'hello' }))
    const seen: string[] = []
    const dataUrls = new RepoIconDataUrls({
      repos: () => [ghesRepo, publicRepo],
      fetch: async (url) => {
        seen.push(url)
        if (url === 'https://github.com/octocat.png?size=64') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://avatars.githubusercontent.com/u/1?v=4&s=64' }
          })
        }
        return new Response(new Uint8Array(Buffer.from(TINY_PNG_BASE64, 'base64')), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      },
      encoder: () => undefined
    })

    const ids = dataUrls.idsByRepo()
    expect(Object.keys(ids)).toEqual(['local|pub'])
    const publicId = ids['local|pub']
    const reply = await dataUrls.read([publicId])
    expect(reply).toEqual({
      icons: [{ id: publicId, dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}` }]
    })
    expect(seen).toEqual([
      'https://github.com/octocat.png?size=64',
      'https://avatars.githubusercontent.com/u/1?v=4&s=64'
    ])
  })

  it('blocks off-host, non-default-port, and internal-IP icon redirect hops', async () => {
    const cases: { repo: Repo; redirectTo: string; initialUrl: string }[] = [
      {
        repo: makeRepo('off-host', githubAvatarIcon({ owner: 'octocat', repo: 'hello' })),
        initialUrl: 'https://github.com/octocat.png?size=64',
        redirectTo: 'https://evil.example/avatar.png'
      },
      {
        repo: makeRepo('bad-port', githubAvatarIcon({ owner: 'octocat', repo: 'hello' })),
        initialUrl: 'https://github.com/octocat.png?size=64',
        redirectTo: 'https://avatars.githubusercontent.com:8443/u/1'
      },
      {
        repo: makeRepo('favicon-ssrf', {
          type: 'image',
          src: 'https://www.google.com/s2/favicons?domain=example.com&sz=64',
          source: 'favicon'
        }),
        initialUrl: 'https://www.google.com/s2/favicons?domain=example.com&sz=64',
        redirectTo: 'https://169.254.169.254/latest/meta-data'
      }
    ]

    for (const { repo, redirectTo, initialUrl } of cases) {
      const seen: string[] = []
      const dataUrls = new RepoIconDataUrls({
        repos: () => [repo],
        fetch: async (url) => {
          seen.push(url)
          return new Response(null, { status: 302, headers: { location: redirectTo } })
        },
        encoder: () => undefined
      })
      const id = dataUrls.idsByRepo()[`local|${repo.id}`]
      expect(await dataUrls.read([id])).toEqual({ icons: [{ id, dataUrl: null }] })
      expect(seen).toEqual([initialUrl])
    }
  })
})
