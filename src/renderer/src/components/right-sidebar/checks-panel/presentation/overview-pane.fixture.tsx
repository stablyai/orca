import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type { GitHubPRStack } from '#shared/github/pull-requests/pull-request-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesResult,
  HostedReviewReviewer,
  HostedReviewReviewState
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type {
  HostedReviewInfo,
  HostedReviewProvider
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { PullRequestSidebarDetailStates } from '../review-data/pull-request-sidebar-detail-state'
import type { HostedReviewAccess } from '../review-data/hosted-review-access-cache'
import { OverviewPane } from './overview-pane'

const BODY = `# Summary
## ELI5
The pull request sidebar used to show a strip of buttons above everything else. Now each action lives next to the thing it changes: Merge sits in the header, reviewers and labels are rows you edit in place, and comments read as one compact activity list.
## What changed
### Header
- \`pull-request-sidebar-header.tsx\` owns the byline, state and inline actions through one action scope.
### Removed
- The triage strip and its conflict summary are removed.
### Properties
- \`pull-request-properties.tsx\` renders branch, checks, reviewers and labels on a shared property grid.
## Testing
- Opened 12 pull requests across 4 repositories and switched between them at 260, 420 and 800px.
- Merged, marked ready and re-ran checks from the header on a draft and a failing pull request.`
const picture = (login: string, color: string): string =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="${color}"/><text x="10" y="13.5" font-size="10" font-weight="600" font-family="sans-serif" text-anchor="middle" fill="#fff">${login[0]}</text></svg>`)}`
const person = (login: string, color: string, state: HostedReviewReviewState | null) => ({
  kind: 'user' as const,
  login,
  avatarUrl: picture(login, color),
  requested: state === null,
  state
})
const REVIEWERS: HostedReviewReviewer[] = [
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

const LONG_WORD =
  'src/renderer/src/components/right-sidebar/checks-panel/presentation/overview-pane.tsx'
const LONG_BODY = `${BODY}
## ${'A heading that keeps going well past the edge of the panel '.repeat(2)}
${'This paragraph is long enough to fill several lines at every width. '.repeat(6)}
- https://example.com/${'a-very-long-path/'.repeat(12)}
- \`${LONG_WORD}\`

| Setting | Before | After |
| --- | --- | --- |
| ${LONG_WORD} | ${LONG_WORD} | on |`
const MANY_REVIEWERS = Array.from({ length: 24 }, (_, index) =>
  person(
    `${index}-reviewer-with-a-very-long-handle-to-cut`,
    '#0ea5e9',
    index % 3 ? null : 'APPROVED'
  )
)
const MANY_LABELS = Array.from({ length: 18 }, (_, index) => ({
  name: `area: ${index} ${'long label name '.repeat(index % 5 === 0 ? 5 : 1)}`.trim(),
  color: ['a855f7', '0ea5e9', 'f59e0b', 'ffffff', '000000'][index % 5]
}))

type State = {
  provider?: HostedReviewProvider
  body?: string
  /** What the permissions read found; null while it runs or when it failed. */
  access?: Partial<HostedReviewPropertiesResult> | 'legacy' | null
  accessError?: string
  details?: 'loaded' | 'loading' | 'error'
  stack?: GitHubPRStack
}

const LIMIT = 'GitHub rate limit reached.'
const CAN_EDIT: HostedReviewPropertiesResult = {
  reviewers: REVIEWERS,
  labels: LABELS,
  author: 'morgan-d',
  canClose: true,
  canReopen: true,
  canChangeDraft: true,
  canEditLabels: true,
  canRequestReviewers: true,
  allowsMultipleReviewers: true
}
const ONLY_READ = { canChangeDraft: false, canEditLabels: false, canRequestReviewers: false }

// Unsaved edits stay with their review, so each fixture shows its own.
let reviews = 0

function detailsOf(
  read: State['details'],
  body: string
): PullRequestSidebarDetailStates['description'] {
  if (read === 'loading') {
    return { status: 'loading' }
  }
  return read === 'error'
    ? { status: 'error', message: LIMIT }
    : { status: 'loaded', data: { body }, empty: body === '' }
}

function Pane({
  provider = 'github',
  body = BODY,
  access,
  accessError,
  details = 'loaded',
  stack
}: State): React.JSX.Element {
  const [number] = useState(() => ++reviews)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  const [known] = useState<HostedReviewAccess | null>(() =>
    access === null || access === 'legacy' ? access : { ...CAN_EDIT, ...access }
  )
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
  const item = {
    id: 'pr',
    type: 'pr' as const,
    number,
    title: review.title,
    state: 'open' as const,
    url: review.url,
    labels: LABELS.map(({ name }) => name),
    labelColors: Object.fromEntries(LABELS.map(({ name, color }) => [name, color])),
    updatedAt: '',
    author: 'morgan-d',
    reviewRequests: [],
    hasTeamReviewRequests: false,
    latestReviews: [
      { login: 'style-review-bot', state: 'COMMENTED', avatarUrl: picture('s', '#ea580c') }
    ]
  }
  const ignore = (): void => {}
  return (
    <div ref={setPanel} className="bg-sidebar">
      <OverviewPane
        review={review}
        stackMap={stack ? { stack, currentPRNumber: 12345, onOpenPullRequest: ignore } : null}
        permissions={{
          access: known,
          readAt: 0,
          exact: {
            reviewKey: `overview-fixture-${number}`,
            repo: {
              id: 'fixture-repo',
              path: '/fixture/acme-web',
              displayName: 'acme-web',
              badgeColor: '#737373',
              addedAt: 0
            },
            target:
              provider === 'gitlab'
                ? { provider, number, projectRef: { host: 'gitlab.example', path: 'acme/web' } }
                : {
                    provider: 'github',
                    number,
                    prRepo: { host: 'github.com', owner: 'acme', repo: 'acme-web' }
                  }
          },
          error: accessError !== undefined,
          errorMessage: accessError ?? '',
          loading: !known && accessError === undefined,
          reload: ignore,
          onChanged: ignore,
          setLabels: ignore
        }}
        details={{
          description: detailsOf(details, body),
          reviewers:
            details === 'loaded'
              ? {
                  status: 'loaded',
                  data: { item, decision: null, rows: [], labels: item.labels },
                  empty: false
                }
              : details === 'loading'
                ? { status: 'loading' }
                : { status: 'error', message: LIMIT }
        }}
        detailsReadAt={0}
        onReloadDetails={ignore}
        onSaveDescription={async () => {}}
        boundary={panel}
      />
    </div>
  )
}

const WIDTHS = [220, 350, 500]

const paneAt = (
  state: State = {},
  interact?: ComponentFixture['interact'],
  widths = WIDTHS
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

const NOBODY = { reviewers: [], labels: [] }

export const full = paneAt()
export const fullWide = paneAt({}, undefined, [420, 760])
export const stacked = paneAt({ stack: STACK })
export const stackedOpen = paneAt({ stack: STACK }, expandStacks)
export const empty = paneAt({ body: '', access: NOBODY })
export const readOnly = paneAt({ access: ONLY_READ })
export const readOnlyEmpty = paneAt({ body: '', access: { ...ONLY_READ, ...NOBODY } })
export const loading = paneAt({ details: 'loading', access: null })
export const failedRows = paneAt({ access: null, accessError: LIMIT })
export const failedDescription = paneAt({ details: 'error' })
export const long = paneAt({
  body: LONG_BODY,
  access: { reviewers: MANY_REVIEWERS, labels: MANY_LABELS }
})
export const gitlab = paneAt({
  provider: 'gitlab',
  access: {
    reviewers: [
      { ...person('long-handle-contributor-28ch', '#0ea5e9', 'APPROVED'), id: 7, requested: true }
    ],
    labels: [
      { name: 'priority::high', color: '#dc2626' },
      { name: 'backend', color: '#0ea5e9' }
    ],
    allowsMultipleReviewers: false
  }
})
export const olderServer = paneAt({ access: 'legacy' })
export const summaryOnly = paneAt({ provider: 'bitbucket' })
