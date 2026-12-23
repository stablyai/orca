import { describe, expect, it } from 'vitest'
import { searchCmdJProjectResults } from './palette-project-results'

function searchRepoNames(displayNames: readonly string[], query: string) {
  return searchCmdJProjectResults({
    query,
    projectGroups: [],
    repos: displayNames.map((displayName, index) => ({
      id: `repo-${index}`,
      path: `/repos/${index}`,
      displayName,
      badgeColor: '',
      addedAt: 0
    })),
    projects: [],
    projectHostSetups: []
  })
}

describe('Cmd+J project results', () => {
  it('lists a single Han character only at the start of a name, and no single Latin letter', () => {
    const search = (query: string) =>
      searchRepoNames(['前端项目', '大前端'], query).map((result) => [
        result.title,
        result.qualityClass
      ])

    expect(search('前')).toEqual([['前端项目', 'partial-evidence']])
    expect(search('前端项目')).toEqual([['前端项目', 'exact-intent']])
    expect(search('f')).toEqual([])
  })

  it('keeps Devanagari vowel signs inside words so a different word does not match', () => {
    const titles = searchRepoNames(['किताब', 'कितना'], 'किताब').map((result) => result.title)

    expect(titles).toEqual(['किताब'])
  })
})
