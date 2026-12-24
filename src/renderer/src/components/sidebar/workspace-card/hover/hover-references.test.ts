import { expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import type { WorktreeCardPrDisplay } from '../review/worktree-card-pr-display'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import { getHoverReferences } from './hover-references'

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

type Source = Parameters<typeof getHoverReferences>[0]

function references(
  source: Partial<Source>,
  { cardTitle = 'x', hostOff = false }: { cardTitle?: string; hostOff?: boolean } = {}
) {
  return getHoverReferences(
    {
      repo: REPO,
      review: null,
      issue: null,
      linearIssue: null,
      showAttachmentCollection: false,
      ...source
    },
    { cardTitle, hostOff, t: translate }
  )
}

it('marks a pull request title that the card title already says', () => {
  const review = pullRequest('harbor')
  const [same] = references({ review }, { cardTitle: ' Add CSV export ' })
  expect(same).toMatchObject({ title: 'Add CSV export', repeatsCard: true, number: '#412' })
  expect(references({ review }, { cardTitle: 'csv-export' })[0].repeatsCard).toBe(false)
})

it('names the repository and target branch only when they are unusual', () => {
  expect(references({ review: pullRequest('harbor') })[0].facts).toEqual([])
  expect(references({ review: pullRequest('docs', 'release/2') })[0].facts).toEqual([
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
    references({
      workspace: makeWorktree({ id: 'w', repoId: 'repo', linkedItems }),
      review: pullRequest('harbor'),
      showAttachmentCollection: true,
      linkedItemsFilter
    }).map(({ row }) => row.item.number)
  expect(numbers()).toEqual([412, 405, 377])
  expect(numbers('reviews')).toEqual([412, 405])
  expect(numbers('tasks')).toEqual([377])
})

it('names the site or organization only for issues that would read the same', () => {
  const jira = (site: string, key: string): WorkspaceAttachment => ({
    provider: 'jira',
    type: 'issue',
    number: 0,
    identifier: key,
    jiraIdentifier: key,
    url: `https://${site}.atlassian.net/browse/${key}`
  })
  const linear = (organization: string): WorkspaceAttachment => ({
    provider: 'linear',
    type: 'issue',
    number: 0,
    identifier: 'ENG-1',
    linearIdentifier: 'ENG-1',
    url: `https://linear.app/${organization}/issue/ENG-1`
  })
  const linkedItems = [
    jira('alpha', 'OPS-1'),
    jira('beta', 'OPS-1'),
    jira('beta', 'OPS-2'),
    linear('north'),
    linear('south')
  ]
  const facts = references({
    workspace: makeWorktree({ id: 'w', repoId: 'repo', linkedItems }),
    showAttachmentCollection: true
  }).map((reference) => reference.facts.join(' · '))
  expect(facts.toSorted()).toEqual([
    'Jira',
    'Jira · alpha.atlassian.net',
    'Jira · beta.atlassian.net',
    'Linear · north',
    'Linear · south'
  ])
})

it('keeps a last known state on every path while the host is off or the details are old', () => {
  const review = pullRequest('harbor')
  const saved: WorkspaceAttachment = {
    provider: 'github',
    type: 'pr',
    number: 412,
    url: review.url
  }
  const workspace = makeWorktree({ id: 'w', repoId: 'repo', linkedItems: [saved] })
  const old = {
    [getWorkspaceAttachmentKey(saved)]: {
      title: 'Add CSV export',
      url: 'https://github.com/example/harbor/pull/412',
      stale: true
    }
  }
  const stale = (source: Partial<Source>, hostOff: boolean) =>
    references({ review, ...source }, { hostOff }).map((reference) => reference.stale)
  // Found by its branch only, a single saved link, and the whole list.
  expect(stale({}, true)).toEqual([true])
  expect(stale({ workspace }, true)).toEqual([true])
  expect(stale({ workspace, showAttachmentCollection: true }, true)).toEqual([true])
  expect(stale({ workspace, referenceDetails: old }, false)).toEqual([true])
  expect(stale({ workspace }, false)).toEqual([false])
})

it('names a plain link by its host once, and tells two on one tracker apart', () => {
  const linkedItems = [42, 43].map((id): WorkspaceAttachment => ({
    provider: 'link',
    type: 'issue',
    number: 0,
    url: `https://bugs.example.org/show_bug.cgi?id=${id}`
  }))
  const links = references({
    showAttachmentCollection: true,
    workspace: makeWorktree({ id: 'repo::/harbor', repoId: 'repo', linkedItems })
  })
  expect(links.map(({ number, facts }) => [number, ...facts])).toEqual([
    ['bugs.example.org', '/show_bug.cgi?id=43'],
    ['bugs.example.org', '/show_bug.cgi?id=42']
  ])
})
