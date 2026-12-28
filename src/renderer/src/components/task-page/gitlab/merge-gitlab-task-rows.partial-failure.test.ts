import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { gitLabRepoKey } from './gitlab-task-repo-selector'
import { mergeGitLabTaskRows } from './merge-gitlab-task-rows'

const repo = (id: string): Repo => ({
  id,
  path: `/src/${id}`,
  displayName: id,
  badgeColor: '',
  addedAt: 0
})
const failing = (type: string) => ({
  status: 'fulfilled' as const,
  value: { items: [], error: { type, message: type } }
})

describe('GitLab task rows when some projects fail', () => {
  it('reports projects whose rows are missing, but not an unclassified non-GitLab answer', () => {
    const repos = ['ok', 'auth', 'limited', 'offline', 'other'].map(repo)

    const { failed } = mergeGitLabTaskRows(
      repos,
      repos,
      [
        { status: 'fulfilled', value: { items: [] } },
        failing('permission_denied'),
        failing('rate_limited'),
        { status: 'rejected', reason: new Error('host unreachable') },
        failing('unknown')
      ],
      []
    )

    expect([...failed]).toEqual(
      ['auth', 'limited', 'offline'].map((id) => gitLabRepoKey(id, 'local'))
    )
  })
})
