import { expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import type { WorktreeCardPrDisplay } from '../review/worktree-card-pr-display'
import { getHoverReferenceRows, getHoverReferenceText } from './hover-references'

const REPO: Repo = {
  id: 'repo',
  path: '/harbor',
  displayName: 'harbor',
  badgeColor: '',
  addedAt: 1,
  gitRemoteIdentity: {
    canonicalKey: 'github.com/example/harbor',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/example/harbor.git'
  }
}

function pullRequest(repo: string, baseRefName = 'main'): WorktreeCardPrDisplay {
  return {
    provider: 'github',
    number: 412,
    title: 'Add CSV export',
    url: `https://github.com/example/${repo}/pull/412`,
    state: 'open',
    status: 'success',
    updatedAt: '2026-12-01T00:00:00.000Z',
    mergeable: 'MERGEABLE',
    baseRefName
  }
}

function textOf(review: WorktreeCardPrDisplay, cardTitle: string) {
  const [row] = getHoverReferenceRows({
    review,
    issue: null,
    linearIssue: null,
    showAttachmentCollection: false
  })
  return getHoverReferenceText(row, cardTitle, REPO, translate)
}

it('leaves out a pull request title that the card title already says', () => {
  expect(textOf(pullRequest('harbor'), ' Add CSV export ')).toEqual({
    title: null,
    number: '#412',
    facts: []
  })
  expect(textOf(pullRequest('harbor'), 'csv-export').title).toBe('Add CSV export')
})

it('names the repository and target branch only when they are unusual', () => {
  expect(textOf(pullRequest('harbor'), 'x').facts).toEqual([])
  expect(textOf(pullRequest('docs', 'release/2'), 'x').facts).toEqual([
    'Target: release/2',
    'example/docs'
  ])
})

it('lists the live pull request, the stored ones, then issues, and filters by kind', () => {
  const linkedItems: WorkspaceAttachment[] = [
    { provider: 'github', type: 'issue', number: 377 },
    {
      provider: 'github',
      type: 'pr',
      number: 405,
      url: 'https://github.com/example/harbor/pull/405'
    }
  ]
  const numbers = (linkedItemsFilter?: 'reviews' | 'tasks') =>
    getHoverReferenceRows({
      workspace: makeWorktree({ id: 'w', repoId: 'repo', linkedItems }),
      review: pullRequest('harbor'),
      issue: null,
      linearIssue: null,
      showAttachmentCollection: true,
      linkedItemsFilter
    }).map((row) => row.item.number)
  expect(numbers()).toEqual([412, 405, 377])
  expect(numbers('reviews')).toEqual([412, 405])
  expect(numbers('tasks')).toEqual([377])
})
