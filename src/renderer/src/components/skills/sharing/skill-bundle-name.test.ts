import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'
import { derivedBundleName } from './skill-bundle-name'

function skill(name: string): DiscoveredSkill {
  return {
    id: name,
    name,
    description: null,
    providers: ['agent-skills'],
    sourceKind: 'home',
    sourceLabel: 'Agent Skills home',
    rootPath: '/skills',
    directoryPath: `/skills/${name}`,
    skillFilePath: `/skills/${name}/SKILL.md`,
    installed: true,
    updatedAt: null
  }
}

describe('derivedBundleName', () => {
  it('keeps accented Latin letters readable for one skill and for several', () => {
    expect([
      derivedBundleName([skill('Café Helper')]),
      derivedBundleName([skill('Über Straße'), skill('Lint')])
    ]).toEqual(['cafe-helper', 'uber-strasse-and-1-more'])
  })
})
