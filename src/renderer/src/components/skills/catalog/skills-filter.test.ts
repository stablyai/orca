import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import { filterSkills, type SkillsFilterState } from './skills-filter'

function makeSkill(overrides: Partial<DiscoveredSkill> = {}): DiscoveredSkill {
  return {
    id: 'skill-1',
    name: 'pdf-processing',
    description: 'Create and edit PDF documents',
    providers: ['claude', 'codex'],
    sourceKind: 'bundled',
    sourceLabel: 'Bundled',
    rootPath: '/Users/alice/.claude/skills',
    directoryPath: '/Users/alice/.claude/skills/pdf-processing',
    skillFilePath: '/Users/alice/.claude/skills/pdf-processing/SKILL.md',
    installed: true,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function makeFilters(overrides: Partial<SkillsFilterState> = {}): SkillsFilterState {
  return {
    query: '',
    sourceKind: 'all',
    agent: 'all',
    ...overrides
  }
}

describe('filterSkills', () => {
  it('matches multi-word queries across fields in any order', () => {
    const pdfSkill = makeSkill()
    const gitSkill = makeSkill({
      id: 'skill-2',
      name: 'git-commit',
      description: 'Draft conventional commit messages',
      providers: ['codex'],
      sourceKind: 'repo',
      sourceLabel: 'Repository',
      rootPath: '/repo/.agents/skills',
      directoryPath: '/repo/.agents/skills/git-commit',
      skillFilePath: '/repo/.agents/skills/git-commit/SKILL.md'
    })

    expect(
      filterSkills([pdfSkill, gitSkill], makeFilters({ query: 'claude pdf' })).map((s) => s.id)
    ).toEqual(['skill-1'])
    expect(
      filterSkills([pdfSkill, gitSkill], makeFilters({ query: 'pdf codex' })).map((s) => s.id)
    ).toEqual(['skill-1'])
    expect(
      filterSkills([pdfSkill, gitSkill], makeFilters({ query: '  bundled   edit  ' })).map(
        (s) => s.id
      )
    ).toEqual(['skill-1'])
    expect(
      filterSkills([pdfSkill, gitSkill], makeFilters({ query: 'repo commit' })).map((s) => s.id)
    ).toEqual(['skill-2'])
  })

  it('requires every search word to match', () => {
    const skill = makeSkill()

    expect(filterSkills([skill], makeFilters({ query: 'pdf nonexistent' }))).toEqual([])
  })

  it('matches translated source labels and decomposed Unicode across search words', () => {
    const skill = makeSkill({
      id: 'skill-cafe',
      name: 'cafe\u0301-helper',
      description: 'Summarize release notes',
      sourceLabel: 'Bundled'
    })
    const sourceLabels = new Map([['Bundled', 'Integrado']])

    expect(
      filterSkills([skill], makeFilters({ query: 'integrado caf\u00e9' }), new Map(), sourceLabels)
    ).toEqual([skill])
  })

  it('still respects sourceKind, agent, empty query, and max query length', () => {
    const skill = makeSkill()
    const agentByRoot = new Map([[skill.rootPath, 'claude']])

    expect(filterSkills([skill], makeFilters({ query: '   ' }))).toEqual([skill])
    expect(
      filterSkills([skill], makeFilters({ query: 'pdf', sourceKind: 'repo' }), agentByRoot)
    ).toEqual([])
    expect(
      filterSkills([skill], makeFilters({ query: 'pdf', agent: 'codex' }), agentByRoot)
    ).toEqual([])
    expect(
      filterSkills([skill], makeFilters({ query: 'a'.repeat(3000) }), agentByRoot)
    ).toEqual([])
  })
})
