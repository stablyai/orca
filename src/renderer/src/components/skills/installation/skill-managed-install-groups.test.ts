import { describe, expect, it } from 'vitest'
import type { ManagedSkillInstall } from '#shared/skills/installation/skill-install-contract'
import { groupManagedSkillInstalls } from './skill-managed-install-groups'

function install(name: string, providers: string[] | undefined): ManagedSkillInstall {
  return {
    name,
    packageId: 'pkg',
    versionId: 'v1',
    packageDigest: 'a'.repeat(64),
    bundleDigest: 'b'.repeat(64),
    scope: 'global',
    destinationIdentity: 'global',
    destination: { scope: 'global' },
    ...(providers ? { providers } : {}),
    installedAt: '2027-01-01T00:00:00.000Z',
    state: 'unchanged'
  }
}

describe('groupManagedSkillInstalls', () => {
  it('keeps bundle installs with different provider selections in separate groups', () => {
    const groups = groupManagedSkillInstalls([
      install('review', ['codex', 'claude']),
      install('lint', ['codex']),
      install('audit', ['claude', 'codex']),
      install('solo-a', undefined),
      install('solo-b', [])
    ])
    expect(groups.map((group) => group.installs.map((i) => i.name))).toEqual([
      ['audit', 'review'],
      ['lint'],
      ['solo-a'],
      ['solo-b']
    ])
  })
})
