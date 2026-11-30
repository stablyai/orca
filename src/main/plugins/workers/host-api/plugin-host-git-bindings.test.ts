import { expect, it } from 'vitest'
import { projectGitHistoryAnswer } from './plugin-host-git-bindings'

// The one mapping between the runtime history page and the plugin answer: statistics must survive
// it, and a commit Git reports no diff for must stay null instead of a made-up zero.

it('carries each commit statistic and keeps a stat-less commit null', () => {
  const answer = projectGitHistoryAnswer({
    items: [
      {
        id: 'a'.repeat(40),
        parentIds: [],
        subject: 'with stats',
        author: 'A',
        timestamp: 1,
        statistics: { files: 3, insertions: 12, deletions: 4 },
        references: [{ name: 'main' }]
      },
      { id: 'b'.repeat(40), parentIds: [], subject: 'merge', references: [] }
    ],
    hasMore: false
  })

  expect(answer.commits.map(({ statistics }) => statistics)).toEqual([
    { files: 3, insertions: 12, deletions: 4 },
    null
  ])
  expect(answer.commits[0].refs).toEqual(['main'])
})
