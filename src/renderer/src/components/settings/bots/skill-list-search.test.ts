import { describe, expect, it } from 'vitest'
import { filterSkillList } from './skill-list-search'

describe('bot skill list search', () => {
  it('matches a dotted capital I description when searching istanbul', () => {
    const skills = [
      { id: 'travel', name: 'travel', description: 'Tips for \u0130stanbul trips' },
      { id: 'other', name: 'other', description: 'Unrelated' }
    ]

    expect(filterSkillList(skills, 'istanbul').map((skill) => skill.id)).toEqual(['travel'])
  })

  it('matches a decomposed description when the query is composed', () => {
    const skills = [{ id: 'food', name: 'food', description: 'Cafe\u0301 notes' }]

    expect(filterSkillList(skills, 'Caf\u00e9').map((skill) => skill.id)).toEqual(['food'])
  })
})
