import { describe, expect, it } from 'vitest'
import type { NewIssueDraft } from '@/store/slices/task-creation/new-issue-draft'
import { resolveNewIssueOpenSeed } from './task-page-new-issue-draft'

const forkDraft: NewIssueDraft = {
  title: 'Crash on save',
  body: 'Steps',
  labels: ['fork-only'],
  assignees: [{ login: 'fork-dev', name: null, avatarUrl: '' }],
  repoId: 'repo-1',
  issueSource: 'origin'
}

describe('resolveNewIssueOpenSeed', () => {
  it('restores labels and assignees when the repo still files to the draft source', () => {
    const seed = resolveNewIssueOpenSeed({
      draft: forkDraft,
      selectedRepoIds: ['repo-1'],
      issueSourceForRepo: () => 'origin'
    })
    expect(seed).toEqual({
      title: 'Crash on save',
      body: 'Steps',
      labels: ['fork-only'],
      assignees: forkDraft.assignees,
      repoId: 'repo-1'
    })
  })

  it('keeps title and body but drops labels and assignees after the issue source changed', () => {
    const seed = resolveNewIssueOpenSeed({
      draft: forkDraft,
      selectedRepoIds: ['repo-1'],
      issueSourceForRepo: () => 'upstream'
    })
    expect(seed).toEqual({
      title: 'Crash on save',
      body: 'Steps',
      labels: [],
      assignees: [],
      repoId: 'repo-1'
    })
  })
})
