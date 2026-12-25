import { describe, expect, it } from 'vitest'
import {
  orderGitHubTasks,
  orderGitHubTasksByRepo,
  refreshGitHubTasks,
  type GitHubTaskItem
} from './github-task-order'

const HOUR = 3_600_000
const NOW = Date.parse('2026-12-22T12:00:00Z')
const LIMIT = 4
// A busy, a daily and a quiet repo. Updated times run the other way, as when old issues get comments.
const REPOS = { busy: 1, daily: 24, quiet: 72 }

function row(repo: keyof typeof REPOS, nth: number, dated = true): GitHubTaskItem {
  const created = new Date(NOW - nth * REPOS[repo] * HOUR).toISOString()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ordering reads only the key and these source fields.
  return {
    key: `${repo}#${1000 - nth}`,
    provider: 'github',
    updatedAt: new Date(NOW - (500 - nth) * HOUR).toISOString(),
    source: { repoId: repo, number: 1000 - nth, ...(dated ? { createdAt: created } : {}) }
  } as unknown as GitHubTaskItem
}

const page = (n: number, dated = true) =>
  (['busy', 'daily', 'quiet'] as const).flatMap((repo) =>
    Array.from({ length: LIMIT }, (_, i) => row(repo, n * LIMIT + i, dated))
  )

function listAfter(pages: number, dated = true): string[] {
  const read = Array.from({ length: pages }, (_, n) => page(n, dated))
  return orderGitHubTasks(read.flat(), {
    lastPage: read.at(-1)!,
    perRepoLimit: LIMIT,
    more: true
  }).map((item) => item.key)
}

describe('orderGitHubTasks', () => {
  it.each([
    ['one list', true],
    ['an older host without created dates', false]
  ])('only adds below what is already listed: %s', (_name, dated) => {
    for (let pages = 1; pages < 6; pages += 1) {
      const before = listAfter(pages, dated)
      const after = listAfter(pages + 1, dated)
      expect(after.slice(0, before.length)).toEqual(before)
      expect(after.length).toBeGreaterThan(before.length)
    }
  })

  it('holds a row opened in the same moment as the last one read, until the page after it', () => {
    const same = (repo: keyof typeof REPOS, number: number): GitHubTaskItem => {
      const item = row(repo, 0)
      return { ...item, key: `${repo}#${number}`, source: { ...item.source, number } }
    }
    const first = [same('busy', 101), same('busy', 100), same('quiet', 50)]
    const list = (items: GitHubTaskItem[], lastPage: GitHubTaskItem[], more: boolean) =>
      orderGitHubTasks(items, { lastPage, perRepoLimit: 2, more }).map((item) => item.key)
    expect(list(first, first, true)).toEqual(['busy#101', 'busy#100'])
    const next = [same('busy', 99)]
    expect(list([...first, ...next], next, false)).toEqual([
      'busy#101',
      'busy#100',
      'busy#99',
      'quiet#50'
    ])
  })

  it('shows every row once nothing more can load', () => {
    const items = [...page(0), ...page(1)]
    const shown = orderGitHubTasks(items, {
      lastPage: page(1),
      perRepoLimit: LIMIT,
      more: false
    })
    expect(shown.length).toBe(items.length)
  })
})

describe('orderGitHubTasksByRepo', () => {
  it('groups loaded rows by repo, highest number first within each repo', () => {
    const shuffled = [
      row('quiet', 1),
      row('busy', 2),
      row('busy', 0),
      row('daily', 0),
      row('quiet', 0)
    ]
    expect(orderGitHubTasksByRepo(shuffled).map((rows) => rows.map((item) => item.key))).toEqual([
      ['quiet#1000', 'quiet#999'],
      ['busy#1000', 'busy#998'],
      ['daily#1000']
    ])
  })
})

describe('refreshGitHubTasks', () => {
  it('drops a closed issue, takes a new one, and keeps the pages below', () => {
    const loaded = [...page(0), ...page(1)]
    // busy#1000 closed, so busy#996 moved up; quiet has a new issue, so quiet#997 moved down.
    const first = [
      ...page(0).filter((item) => !['busy#1000', 'quiet#997'].includes(item.key)),
      row('busy', 4),
      row('quiet', -1)
    ]
    const keys = refreshGitHubTasks(loaded, first, LIMIT).map((item) => item.key)
    expect(keys).not.toContain('busy#1000')
    expect(keys).toContain('quiet#1001')
    expect(keys).toContain('quiet#997')
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys.length).toBe(loaded.length)
  })

  it('drops the pages below once a repo fits on its first', () => {
    const daily = page(0).filter((item) => item.source.repoId === 'daily')
    const first = daily.slice(0, LIMIT - 1)
    expect(refreshGitHubTasks([...daily, row('daily', LIMIT)], first, LIMIT)).toEqual(first)
  })
})
