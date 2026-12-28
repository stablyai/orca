import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type { GitHubPRStack } from '#shared/github/pull-requests/pull-request-types'
import type {
  HostedReviewLabel,
  HostedReviewReviewer,
  HostedReviewReviewState
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type {
  HostedReviewInfo,
  HostedReviewProvider
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import { OverviewPane } from './overview-pane'

const BODY = `# Summary
## ELI5
Each action now lives next to the thing it changes: Merge sits in the header, and reviewers and labels are rows you edit in place.
## What changed
### Header
- \`pull-request-sidebar-header.tsx\` owns the byline, state and inline actions.
## Testing
- Opened 12 pull requests across 4 repositories at 260, 420 and 800px.`
const picture = (login: string, color: string): string =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="${color}"/><text x="10" y="13.5" font-size="10" font-weight="600" font-family="sans-serif" text-anchor="middle" fill="#fff">${login[0]}</text></svg>`)}`
const person = (
  login: string,
  color: string,
  state: HostedReviewReviewState | null
): HostedReviewReviewer => ({
  kind: 'user',
  login,
  avatarUrl: picture(login, color),
  requested: state === null,
  state
})
const REVIEWERS = [
  person('long-handle-contributor-28ch', '#0ea5e9', 'APPROVED'),
  person('another-very-long-reviewer-name', '#10b981', null),
  person('release-automation-reviewer-bot', '#f97316', 'COMMENTED'),
  person('style-review-bot', '#ea580c', 'COMMENTED')
]
const LABELS: HostedReviewLabel[] = [
  { name: 'experimental', color: 'a855f7' },
  { name: 'area: native-chat', color: '0ea5e9' },
  { name: 'needs-design-review', color: 'f59e0b' }
]
const entry = {
  url: 'https://example.com/pull',
  state: 'open',
  checksStatus: 'success',
  mergeable: 'MERGEABLE'
} as const
const STACK: GitHubPRStack = {
  number: 41,
  position: 2,
  size: 3,
  baseRefName: 'main',
  entries: [
    { ...entry, position: 1, number: 12305, title: 'Read reviewers and labels', state: 'merged' },
    { ...entry, position: 2, number: 12345, title: 'Move pull request actions into the sidebar' },
    { ...entry, position: 3, number: 12351, title: 'Open changed files', checksStatus: 'pending' }
  ]
}

type State = {
  provider?: HostedReviewProvider
  read?: 'loaded' | 'empty' | 'loading' | 'error'
  canEdit?: boolean
  stack?: GitHubPRStack
}

// Unsaved edits stay with their review, so each fixture shows its own.
let reviews = 0

function Pane({
  provider = 'github',
  read = 'loaded',
  canEdit = true,
  stack
}: State): React.JSX.Element {
  const [number] = useState(() => ++reviews)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  const review: HostedReviewInfo = {
    provider,
    number,
    title: 'Move pull request actions into the sidebar',
    state: 'open',
    url: entry.url,
    status: 'failure',
    checksSummary: { state: 'failure', total: 12, passed: 9, failed: 2, pending: 1, neutral: 0 },
    updatedAt: '2026-12-28T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
  const stateOf = <T,>(data: T, none: T): SidebarDetailState<T> =>
    read === 'loading'
      ? { status: 'loading' }
      : read === 'error'
        ? { status: 'error', message: 'GitHub rate limit reached.' }
        : { status: 'loaded', data: read === 'empty' ? none : data, empty: read === 'empty' }
  const [reviewers] = useState(() => stateOf(REVIEWERS, []))
  const [labels] = useState(() => stateOf(LABELS, []))
  const ignore = (): void => {}
  return (
    <div ref={setPanel} className="bg-sidebar">
      <OverviewPane
        review={review}
        stackMap={stack ? { stack, currentPRNumber: 12345, onOpenPullRequest: ignore } : null}
        description={{
          reviewKey: `overview-fixture-${number}`,
          description: stateOf({ body: BODY }, { body: '' }),
          canEdit,
          onSave: async () => ({ ok: true }),
          onRetry: ignore
        }}
        properties={{
          repo: {
            id: 'fixture-repo',
            path: '/fixture/acme-web',
            displayName: 'acme-web',
            badgeColor: '#737373',
            addedAt: 0
          },
          target: {
            provider: 'github',
            number,
            prRepo: { host: 'github.com', owner: 'acme', repo: 'acme-web' }
          },
          boundary: panel,
          onReload: ignore,
          reviewers: { author: 'morgan-d', reviewers, canEdit, allowsMultiple: true },
          labels: { labels, canEdit, setLabels: ignore }
        }}
      />
    </div>
  )
}

// The fixture browser is 1280px wide, so each state takes two shots.
const NARROW = [220, 260, 350]
const WIDE = [420, 800]

const paneAt = (
  widths: number[],
  state: State = {},
  interact?: ComponentFixture['interact']
): ComponentFixture =>
  defineFixture({
    width: 1276,
    render: () => (
      <div className="flex items-start gap-6">
        {widths.map((width) => (
          <div key={width} className="shrink-0" style={{ width }}>
            <Pane {...state} />
          </div>
        ))}
      </div>
    ),
    interact
  })

async function expandStacks(frame: HTMLElement): Promise<void> {
  frame.querySelectorAll<HTMLElement>('[aria-label="Expand stack #41"]').forEach((b) => b.click())
  await new Promise((resolve) => setTimeout(resolve, 250))
}

const STACKED = { stack: STACK }
const READ_ONLY = { canEdit: false }
const EMPTY = { read: 'empty' } as const
const READ_ONLY_EMPTY = { read: 'empty', canEdit: false } as const
const LOADING = { read: 'loading' } as const
const FAILED = { read: 'error' } as const
const SUMMARY_ONLY = { provider: 'bitbucket' } as const

export const fullNarrow = paneAt(NARROW)
export const fullWide = paneAt(WIDE)
export const stackedNarrow = paneAt(NARROW, STACKED)
export const stackedWide = paneAt(WIDE, STACKED)
export const stackedOpenNarrow = paneAt(NARROW, STACKED, expandStacks)
export const stackedOpenWide = paneAt(WIDE, STACKED, expandStacks)
export const readOnlyNarrow = paneAt(NARROW, READ_ONLY)
export const readOnlyWide = paneAt(WIDE, READ_ONLY)
export const emptyNarrow = paneAt(NARROW, EMPTY)
export const emptyWide = paneAt(WIDE, EMPTY)
export const readOnlyEmptyNarrow = paneAt(NARROW, READ_ONLY_EMPTY)
export const readOnlyEmptyWide = paneAt(WIDE, READ_ONLY_EMPTY)
export const loadingNarrow = paneAt(NARROW, LOADING)
export const loadingWide = paneAt(WIDE, LOADING)
export const failedNarrow = paneAt(NARROW, FAILED)
export const failedWide = paneAt(WIDE, FAILED)
export const summaryOnlyNarrow = paneAt(NARROW, SUMMARY_ONLY)
export const summaryOnlyWide = paneAt(WIDE, SUMMARY_ONLY)
