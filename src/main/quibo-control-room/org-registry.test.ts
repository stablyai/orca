import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listConfiguredOrgs, orgInitials } from './org-registry'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('org-registry', () => {
  it('computes concise rail initials', () => {
    expect(orgInitials('Learning Heroes')).toBe('LH')
    expect(orgInitials('Quibo')).toBe('QB')
    expect(orgInitials('Personal')).toBe('P')
    expect(orgInitials('Mac mini')).toBe('MM')
  })

  it('reads configured organisations from quibo-factory settings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quibo-org-reg-'))
    tempDirs.push(root)
    const pluginDir = join(root, 'plugins-data', 'quibo.quibo-factory')
    await mkdir(pluginDir, { recursive: true })
    await writeFile(
      join(pluginDir, 'settings.json'),
      JSON.stringify({
        organisations: JSON.stringify([
          {
            name: 'Learning Heroes',
            engineUrl: 'http://100.110.82.11:7742',
            engineTokenFile: '/tmp/lh'
          },
          { name: 'Quibo', engineUrl: 'http://100.110.82.11:7741', engineTokenFile: '/tmp/qb' }
        ])
      })
    )
    const orgs = await listConfiguredOrgs(root)
    expect(orgs.map((o) => ({ name: o.name, initials: o.initials, url: o.engineUrl }))).toEqual([
      { name: 'Learning Heroes', initials: 'LH', url: 'http://100.110.82.11:7742' },
      { name: 'Quibo', initials: 'QB', url: 'http://100.110.82.11:7741' }
    ])
  })
})
