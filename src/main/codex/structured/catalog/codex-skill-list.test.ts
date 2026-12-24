import { describe, expect, it } from 'vitest'
import { codexSkillRows } from './codex-skill-list'

const answer = (skills: unknown[]) => ({ data: [{ cwd: '/w', skills }] })

describe('codexSkillRows', () => {
  it('keeps the interface display name beside the technical name', () => {
    const rows = codexSkillRows(
      answer([
        {
          name: 'cartographer',
          path: '/w/skills/cartographer/SKILL.md',
          interface: { displayName: 'Картограф', shortDescription: 'Maps places' }
        }
      ]),
      '/w'
    )
    expect(rows).toEqual([
      {
        name: 'cartographer',
        kind: 'skill',
        path: '/w/skills/cartographer/SKILL.md',
        displayName: 'Картограф',
        description: 'Maps places'
      }
    ])
  })

  it('leaves the row unchanged when the display name repeats the name', () => {
    const rows = codexSkillRows(
      answer([
        { name: 'plain', path: '/w/skills/plain/SKILL.md', interface: { displayName: 'plain' } }
      ]),
      '/w'
    )
    expect(rows[0]).not.toHaveProperty('displayName')
  })
})
