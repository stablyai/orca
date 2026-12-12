import { describe, expect, it } from 'vitest'
import { searchCmdJProjectResults } from './palette-project-results'

describe('Cmd+J project results', () => {
  it('lists a single Han character only at the start of a name, and no single Latin letter', () => {
    const search = (query: string) =>
      searchCmdJProjectResults({
        query,
        projectGroups: [],
        repos: [
          { id: 'repo-1', path: '/repos/web', displayName: '前端项目', badgeColor: '', addedAt: 0 },
          { id: 'repo-2', path: '/repos/app', displayName: '大前端', badgeColor: '', addedAt: 0 }
        ],
        projects: [],
        projectHostSetups: []
      }).map((result) => [result.title, result.qualityClass])

    expect(search('前')).toEqual([['前端项目', 'partial-evidence']])
    expect(search('前端项目')).toEqual([['前端项目', 'exact-intent']])
    expect(search('f')).toEqual([])
  })
})
