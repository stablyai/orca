import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'
import { filterSkills } from './skills-filter'

function skill(name: string, folder: string): DiscoveredSkill {
  const directoryPath = `/Users/me/.claude/skills/${folder}`
  return {
    id: `skill:${name}`,
    name,
    description: null,
    providers: ['claude'],
    sourceKind: 'home',
    sourceLabel: '~/.claude/skills',
    rootPath: '/Users/me/.claude/skills',
    directoryPath,
    skillFilePath: `${directoryPath}/SKILL.md`,
    installed: true,
    updatedAt: null
  }
}

describe('filterSkills', () => {
  it('finds a skill named decomposed (NFD) by typed composed text, in catalog order', () => {
    const decomposed = skill('한글'.normalize('NFD'), 'decomposed')
    const composed = skill('한글메모', 'composed')
    const filtered = filterSkills([decomposed, skill('review', 'review'), composed], {
      query: '한글',
      sourceKind: 'all',
      agent: 'all'
    })
    expect(filtered.map((item) => item.id)).toEqual([decomposed.id, composed.id])
  })

  it('finds a Greek name whose final sigma differs from the typed one', () => {
    const greek = skill('ΟΔΗΓΙΕΣ', 'greek')
    const filtered = filterSkills([greek, skill('review', 'review')], {
      query: 'οδηγιεσ',
      sourceKind: 'all',
      agent: 'all'
    })
    expect(filtered.map((item) => item.id)).toEqual([greek.id])
  })
})
