import { mergeJiraOAuthSites } from './oauth-site-registry'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type * as os from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getSiteFile } from './site-credential-store'

const { home } = vi.hoisted(() => ({ home: { value: '' } }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof os>()),
  homedir: () => home.value
}))

it('loads a token-backed legacy site without migrating or rewriting its registry', async () => {
  home.value = await mkdtemp(join(tmpdir(), 'orca-jira-legacy-'))
  try {
    const directory = join(home.value, '.orca')
    const file = join(directory, 'jira-sites.json')
    const tokenDirectory = join(directory, 'jira-tokens')
    await mkdir(tokenDirectory, { recursive: true })
    const legacy =
      '{"version":1,"activeSiteId":"legacy","sites":[{"id":"legacy","siteUrl":"https://seed.atlassian.net","email":"seed@example.com","displayName":"Seed","accountId":"account"}]}'
    await writeFile(file, legacy)
    await writeFile(join(tokenDirectory, 'bGVnYWN5.enc'), 'seed-token')
    expect(await getSiteFile()).toEqual({
      version: 1,
      activeSiteId: 'legacy',
      selectedSiteId: 'legacy',
      sites: [
        {
          id: 'legacy',
          siteUrl: 'https://seed.atlassian.net',
          email: 'seed@example.com',
          displayName: 'Seed',
          accountId: 'account',
          authType: 'cloud'
        }
      ]
    })
    const { sites } = await getSiteFile()
    const [token] = sites
    const oauth = { ...token, id: 'oauth-seed', authType: 'oauth' as const }
    expect(mergeJiraOAuthSites(sites, [oauth])).toEqual([oauth])
    expect(mergeJiraOAuthSites((await getSiteFile()).sites, [])).toEqual([token])
    expect(await readFile(file, 'utf8')).toBe(legacy)
  } finally {
    await rm(home.value, { recursive: true, force: true })
  }
})
