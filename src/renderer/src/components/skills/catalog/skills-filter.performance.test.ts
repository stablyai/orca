// PR #71330: each missed skill costs one cached-name read; sigma-free queries cache bare strings as before,
// and only the first sigma query folds non-ASCII names and upgrades entries.
import { expect, it, vi } from 'vitest'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'
import { filterSkills } from './skills-filter'

function skill(name: string): DiscoveredSkill {
  return {
    id: name,
    name,
    description: null,
    providers: ['claude'],
    sourceKind: 'home',
    sourceLabel: '~/.claude/skills',
    rootPath: '/skills',
    directoryPath: `/skills/${name}`,
    skillFilePath: `/skills/${name}/SKILL.md`,
    installed: true,
    updatedAt: null
  }
}

it('reads one cached name per missed skill and folds only non-ASCII names, once', () => {
  const skills = [
    ...Array.from({ length: 1_000 }, (_, index) => skill(`host-${index}`)),
    ...Array.from({ length: 10 }, (_, index) => skill(`Κα\u03c3\u03c3άνδρα ${index}`))
  ]
  const gets = vi.spyOn(WeakMap.prototype, 'get')
  const folds = vi.spyOn(String.prototype, 'replaceAll')
  const sets = vi.spyOn(WeakMap.prototype, 'set')
  // Each query folds itself once; only the first sigma query folds the 10 Greek names.
  const counts = ['é', 'ΚΑ\u03a3', 'ΚΑ\u03a3\u03a3', 'è'].map((query) => {
    gets.mockClear()
    folds.mockClear()
    sets.mockClear()
    const found = filterSkills(skills, { query, sourceKind: 'all', agent: 'all' }).length
    const stringEntries = sets.mock.calls.filter(([, value]) => typeof value === 'string').length
    const otherEntries = sets.mock.calls.length - stringEntries
    return [found, gets.mock.calls.length, folds.mock.calls.length, stringEntries, otherEntries]
  })
  gets.mockRestore()
  folds.mockRestore()
  sets.mockRestore()
  expect(counts).toEqual([
    [0, 1_010, 1, 1_010, 0],
    [10, 1_010, 11, 0, 1_010],
    [10, 1_010, 1, 0, 0],
    [0, 1_010, 1, 0, 0]
  ])
})
