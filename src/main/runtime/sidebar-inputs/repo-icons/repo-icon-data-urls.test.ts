import { describe, expect, it } from 'vitest'
import { githubAvatarIcon } from '#shared/repository/appearance/repo-icon'
import type { Repo } from '#shared/repository/repo-types'
import { RepoIconDataUrls } from './repo-icon-data-urls'

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const FAVICON_URL = 'https://www.google.com/s2/favicons?domain=example.com&sz=64'
const GH_URL = 'https://github.com/octocat.png?size=64'

const makeRepo = (id: string, repoIcon: Repo['repoIcon']): Repo => ({
  id,
  path: `/projects/${id}`,
  displayName: id,
  badgeColor: '#737373',
  addedAt: 1,
  repoIcon
})

const redirect = (location: string): Response =>
  new Response(null, { status: 302, headers: { location } })

describe('RepoIconDataUrls', () => {
  it('skips GHES avatars and allows default-port GitHub and favicon CDN redirects', async () => {
    const seen: string[] = []
    const ghesIcon = githubAvatarIcon({ owner: 'acme', repo: 'app', host: 'ghe.corp.example' })
    const dataUrls = new RepoIconDataUrls({
      repos: () => [
        makeRepo('ghes', ghesIcon),
        makeRepo('pub', githubAvatarIcon({ owner: 'octocat', repo: 'hello' })),
        makeRepo('fav', { type: 'image', src: FAVICON_URL, source: 'favicon' })
      ],
      fetch: async (url) => {
        seen.push(url)
        if (url === GH_URL) {
          return redirect('https://avatars.githubusercontent.com/u/1?v=4&s=64')
        }
        if (url === FAVICON_URL) {
          return redirect('https://t0.gstatic.com/faviconV2?url=https://example.com')
        }
        return new Response(new Uint8Array(Buffer.from(PNG_B64, 'base64')), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      },
      encoder: () => undefined
    })

    const ids = dataUrls.idsByRepo()
    expect(Object.keys(ids)).toEqual(['local|pub', 'local|fav'])
    expect(await dataUrls.read([ids['local|pub']])).toEqual({
      icons: [{ id: ids['local|pub'], dataUrl: `data:image/png;base64,${PNG_B64}` }]
    })
    expect(await dataUrls.read([ids['local|fav']])).toEqual({
      icons: [{ id: ids['local|fav'], dataUrl: `data:image/png;base64,${PNG_B64}` }]
    })
    expect(seen).toEqual([
      GH_URL,
      'https://avatars.githubusercontent.com/u/1?v=4&s=64',
      FAVICON_URL,
      'https://t0.gstatic.com/faviconV2?url=https://example.com'
    ])
  })

  it('blocks off-host, non-default-port, and internal-IP redirect hops', async () => {
    const gh = githubAvatarIcon({ owner: 'octocat', repo: 'hello' })
    const fav: Repo['repoIcon'] = { type: 'image', src: FAVICON_URL, source: 'favicon' }
    const cases: [string, Repo['repoIcon'], string, string][] = [
      ['off-host', gh, GH_URL, 'https://evil.example/avatar.png'],
      ['gh-port', gh, GH_URL, 'https://avatars.githubusercontent.com:8443/u/1'],
      ['fav-port', fav, FAVICON_URL, 'https://t0.gstatic.com:8443/faviconV2'],
      ['fav-ip', fav, FAVICON_URL, 'https://169.254.169.254/latest/meta-data']
    ]
    for (const [id, repoIcon, start, target] of cases) {
      const seen: string[] = []
      const dataUrls = new RepoIconDataUrls({
        repos: () => [makeRepo(id, repoIcon)],
        fetch: async (url) => {
          seen.push(url)
          return redirect(target)
        },
        encoder: () => undefined
      })
      const iconId = dataUrls.idsByRepo()[`local|${id}`]
      expect(await dataUrls.read([iconId])).toEqual({ icons: [{ id: iconId, dataUrl: null }] })
      expect(seen).toEqual([start])
    }
  })
})
