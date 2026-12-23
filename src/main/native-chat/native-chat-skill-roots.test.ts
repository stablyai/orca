import { describe, expect, it } from 'vitest'

import { linkedSkillsSection, type LinkedSkillListing } from './native-chat-skill-roots'

function skill(name: string, manualOnly?: true) {
  return {
    name,
    description: 'x'.repeat(300),
    skillFile: `/skills/${name}/SKILL.md`,
    ...(manualOnly ? { manualOnly } : {})
  }
}

describe('linkedSkillsSection fallback index', () => {
  it('gives auto skills the budget before listing manual-only skills compactly', () => {
    const repo: LinkedSkillListing = {
      name: 'Repo',
      skills: [
        ...Array.from({ length: 400 }, (_, i) => skill(`manual-${i}`, true)),
        skill('auto-a'),
        skill('auto-b')
      ]
    }
    const section = linkedSkillsSection([repo], [repo])!
    const manualIntro = section.indexOf(
      'Use these only when the user names one; read its SKILL.md first:'
    )
    expect(section.indexOf('  - auto-b:')).toBeGreaterThan(-1)
    expect(manualIntro).toBeGreaterThan(section.indexOf('  - auto-b:'))
    expect(section).toContain('  - manual-0 → /skills/manual-0/SKILL.md\n')
    expect(section.slice(manualIntro)).toMatch(/ {2}- \d+ more not listed$/)
    expect(section.length).toBeLessThan(12_500)
  })
})
