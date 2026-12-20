import { useLayoutEffect } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { NativeChatGitHubPeekBody } from '@/components/native-chat/links/previews/NativeChatGitHubLinkPeek'
import { WorkItemStateBadge } from './work-item-state-badge'

const FIXTURE_REPO: Repo = {
  id: 'fixture-repo',
  path: '/home/fixture/acme-demo',
  displayName: 'demo',
  badgeColor: '#3b82f6',
  addedAt: 0
}

const AVATAR = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#6366f1"/></svg>'
)}`

function makeItem(overrides: Partial<GitHubWorkItem>): GitHubWorkItem {
  return {
    id: 'issue:1',
    type: 'issue',
    number: 1,
    title: 'Sample issue',
    state: 'open',
    url: 'https://github.com/acme/demo/issues/1',
    labels: [],
    updatedAt: '2026-12-15T12:00:00Z',
    author: 'alex-dev',
    authorAvatarUrl: AVATAR,
    repoId: FIXTURE_REPO.id,
    ...overrides
  }
}

const HOVER_CARD_ITEMS: Record<number, Omit<GitHubWorkItem, 'repoId'>> = {
  101: {
    id: 'issue:101',
    type: 'issue',
    number: 101,
    title: 'Support keyboard navigation across diff hunks',
    state: 'closed',
    stateReason: 'completed',
    url: 'https://github.com/acme/demo/issues/101',
    labels: ['enhancement'],
    updatedAt: '2026-12-15T11:00:00Z',
    author: 'alex-dev',
    authorAvatarUrl: AVATAR,
    commentCount: 5
  },
  102: {
    id: 'issue:102',
    type: 'issue',
    number: 102,
    title: 'Add custom blinking cursor animation to terminal header',
    state: 'closed',
    stateReason: 'not_planned',
    url: 'https://github.com/acme/demo/issues/102',
    labels: ['wontfix'],
    updatedAt: '2026-12-15T10:00:00Z',
    author: 'robin-qa',
    authorAvatarUrl: AVATAR,
    commentCount: 2
  },
  103: {
    id: 'issue:103',
    type: 'issue',
    number: 103,
    title: 'Hover card should show why a closed issue was closed',
    state: 'closed',
    stateReason: 'duplicate',
    url: 'https://github.com/acme/demo/issues/103',
    labels: ['duplicate'],
    updatedAt: '2026-12-15T09:00:00Z',
    author: 'sam-dev',
    authorAvatarUrl: AVATAR,
    commentCount: 1
  },
  104: {
    id: 'issue:104',
    type: 'issue',
    number: 104,
    title: 'Legacy enterprise issue without state_reason field',
    state: 'closed',
    url: 'https://github.com/acme/demo/issues/104',
    labels: ['legacy'],
    updatedAt: '2026-12-15T08:00:00Z',
    author: 'sam-dev',
    authorAvatarUrl: AVATAR,
    commentCount: 0
  },
  201: {
    id: 'pr:201',
    type: 'pr',
    number: 201,
    title: 'Label link hover cards as Issue or PR in the header',
    state: 'open',
    url: 'https://github.com/acme/demo/pull/201',
    labels: [],
    updatedAt: '2026-12-15T12:30:00Z',
    author: 'alex-dev',
    authorAvatarUrl: AVATAR,
    additions: 24,
    deletions: 4
  }
}

export const badges = defineFixture({
  width: 520,
  render: () => (
    <div className="flex flex-col gap-4 bg-background p-4 text-foreground">
      <div className="flex flex-col gap-1.5">
        <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          Issues (neutral fallback)
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <WorkItemStateBadge item={makeItem({ state: 'open' })} closedIssue="neutral" />
          <WorkItemStateBadge
            item={makeItem({ state: 'closed', stateReason: 'completed' })}
            closedIssue="neutral"
          />
          <WorkItemStateBadge
            item={makeItem({ state: 'closed', stateReason: 'not_planned' })}
            closedIssue="neutral"
          />
          <WorkItemStateBadge
            item={makeItem({ state: 'closed', stateReason: 'duplicate' })}
            closedIssue="neutral"
          />
          <WorkItemStateBadge item={makeItem({ state: 'closed' })} closedIssue="neutral" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          Issues (destructive fallback)
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <WorkItemStateBadge item={makeItem({ state: 'closed' })} closedIssue="destructive" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          Pull requests
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <WorkItemStateBadge
            item={makeItem({ type: 'pr', state: 'open' })}
            closedIssue="neutral"
          />
          <WorkItemStateBadge
            item={makeItem({ type: 'pr', state: 'draft' })}
            closedIssue="neutral"
          />
          <WorkItemStateBadge
            item={makeItem({ type: 'pr', state: 'merged' })}
            closedIssue="neutral"
          />
          <WorkItemStateBadge
            item={makeItem({ type: 'pr', state: 'closed' })}
            closedIssue="neutral"
          />
        </div>
      </div>
    </div>
  )
})

function HoverCards(): React.JSX.Element {
  useLayoutEffect(() => {
    const { gh } = window.api
    const original = gh.workItemByOwnerRepo
    gh.workItemByOwnerRepo = async ({ number }) => HOVER_CARD_ITEMS[number] ?? null
    return () => {
      gh.workItemByOwnerRepo = original
    }
  }, [])

  return (
    <div className="native-chat-appearance flex flex-col gap-3 bg-background p-4">
      {[101, 102, 103, 104, 201].map((number) => (
        <div
          key={number}
          className="rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-floating"
        >
          <NativeChatGitHubPeekBody
            source={{ kind: 'repo', repo: FIXTURE_REPO }}
            link={{
              slug: { owner: 'acme', repo: 'demo', host: 'github.com' },
              number,
              type: HOVER_CARD_ITEMS[number].type
            }}
          />
        </div>
      ))}
    </div>
  )
}

export const hoverCards = defineFixture({
  width: 360,
  store: { repos: [FIXTURE_REPO] },
  render: () => <HoverCards />,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})
