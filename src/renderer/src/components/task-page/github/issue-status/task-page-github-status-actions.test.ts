import { describe, expect, it } from 'vitest'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import {
  getTaskPageGitHubDuplicateCandidates,
  validateTaskPageGitHubDuplicateTarget
} from './task-page-github-status-actions'

const makeIssue = (number: number, title: string): GitHubWorkItem => ({
  id: `issue-${number}`,
  type: 'issue',
  number,
  title,
  state: 'open',
  url: `https://github.com/org/repo/issues/${number}`,
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: 'alice',
  repoId: 'repo-1'
})

describe('getTaskPageGitHubDuplicateCandidates', () => {
  it('matches decomposed titles with a composed query and vice versa', () => {
    const items = [
      makeIssue(1, 'Café sync fails'),
      makeIssue(2, 'Café menu crash'.normalize('NFD')),
      makeIssue(3, 'Other issue')
    ]

    expect(
      getTaskPageGitHubDuplicateCandidates(items, 1, 'Café menu'.normalize('NFC')).map(
        (item) => item.number
      )
    ).toEqual([2])

    expect(
      getTaskPageGitHubDuplicateCandidates(items, 2, 'Café sync'.normalize('NFD')).map(
        (item) => item.number
      )
    ).toEqual([1])

    expect(
      getTaskPageGitHubDuplicateCandidates(items, 1, 'cafe').map((item) => item.number)
    ).toEqual([2])
  })

  it('finds and accepts an issue typed with its leading hash', () => {
    const items = [makeIssue(1, 'First'), makeIssue(2, 'Second')]

    expect(getTaskPageGitHubDuplicateCandidates(items, 1, '#2').map((item) => item.number)).toEqual(
      [2]
    )
    expect(validateTaskPageGitHubDuplicateTarget('#2', 1)).toEqual({ ok: true, duplicateOf: 2 })
  })
})
