import type {
  HostedReviewLabel,
  HostedReviewReviewer,
  HostedReviewReviewState
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { SidebarDetailState, SidebarReviewersData } from './pull-request-sidebar-detail-state'
import type { useHostedReviewAccess } from './use-hosted-review-access'

type Permissions = Pick<
  ReturnType<typeof useHostedReviewAccess>,
  'access' | 'readAt' | 'error' | 'errorMessage'
>
/** What the pull request's details say, and when that read began. */
type DetailsCopy = { state: SidebarDetailState<SidebarReviewersData>; readAt: number }
/** What the row already shows; null when it shows nothing yet. */
type Known = { at: number; empty: boolean } | null

/** One Overview row: its values, and whether they can be changed here. */
type OverviewProperty<T> = {
  state: SidebarDetailState<T[]>
  readAt: number
  canEdit: boolean
  /** The values come from the pull request's details, so Retry reads those. */
  fromDetails: boolean
}

const REVIEW_STATES: ReadonlySet<string> = new Set<HostedReviewReviewState>([
  'APPROVED',
  'CHANGES_REQUESTED',
  'COMMENTED',
  'DISMISSED',
  'PENDING'
])

const isReviewState = (state: string | null | undefined): state is HostedReviewReviewState =>
  REVIEW_STATES.has(state ?? '')

const loaded = <T>(data: T[]): SidebarDetailState<T[]> => ({
  status: 'loaded',
  data,
  empty: data.length === 0
})

function labelsInDetails({ item, labels }: SidebarReviewersData): HostedReviewLabel[] {
  return labels.map((name) => ({ name, color: item?.labelColors?.[name] ?? '' }))
}

/**
 * Null unless the details name everyone. They say that a team was asked but not which one, and a
 * limited read leaves out the past reviews, or the word on teams next to requests it kept from before.
 */
function reviewersInDetails(item: GitHubWorkItemDetails['item']): HostedReviewReviewer[] | null {
  const { reviewRequests, latestReviews } = item
  if (!reviewRequests || !latestReviews || item.hasTeamReviewRequests !== false) {
    return null
  }
  const people = new Map<string, HostedReviewReviewer>()
  for (const { login, state, avatarUrl } of latestReviews) {
    people.set(login.toLowerCase(), {
      kind: 'user',
      login,
      avatarUrl: avatarUrl ?? '',
      requested: false,
      state: isReviewState(state) ? state : 'COMMENTED'
    })
  }
  for (const { login, avatarUrl } of reviewRequests) {
    const reviewed = people.get(login.toLowerCase())
    people.set(login.toLowerCase(), {
      kind: 'user',
      login,
      avatarUrl,
      requested: true,
      state: reviewed?.state ?? null
    })
  }
  return [...people.values()]
}

/**
 * The newest answer that names everyone wins: the permissions read, a landed save or the details. One
 * that can't replaces nothing, but a row that shows no one stays out (null) rather than say "none".
 */
function overviewProperty<T>(
  permissions: Permissions,
  list: T[] | undefined,
  canEdit: boolean,
  known: Known,
  details: DetailsCopy,
  inDetails: (data: SidebarReviewersData) => T[] | null
): OverviewProperty<T> | null {
  const { access, readAt, error, errorMessage } = permissions
  const readOnly = { readAt: details.readAt, canEdit: false, fromDetails: true }
  if (!access) {
    const state = error
      ? ({ status: 'error', message: errorMessage } as const)
      : ({ status: 'loading' } as const)
    return { ...readOnly, state, fromDetails: false }
  }
  if (list) {
    return { state: loaded(list), readAt, canEdit, fromDetails: false }
  }
  const newest =
    details.state.status === 'loaded' && (!known || details.readAt >= known.at)
      ? details.state.data
      : null
  const copy = newest?.item ? inDetails(newest) : null
  if (copy) {
    return { ...readOnly, state: loaded(copy) }
  }
  if (known && !(known.empty && newest)) {
    // The row keeps what it shows while it is given nothing.
    return { ...readOnly, state: { status: 'loading' } }
  }
  return details.state.status === 'loaded' ? null : { ...readOnly, state: details.state }
}

export function overviewLabels(
  permissions: Permissions,
  known: Known,
  details: DetailsCopy
): OverviewProperty<HostedReviewLabel> | null {
  const access = permissions.access === 'legacy' ? null : permissions.access
  return overviewProperty(
    permissions,
    access?.labels,
    Boolean(access?.canEditLabels),
    known,
    details,
    labelsInDetails
  )
}

export function overviewReviewers(
  permissions: Permissions,
  known: Known,
  details: DetailsCopy
): OverviewProperty<HostedReviewReviewer> | null {
  const access = permissions.access === 'legacy' ? null : permissions.access
  return overviewProperty(
    permissions,
    access?.reviewers,
    // Null means GitHub didn't say; a save it refuses then says why.
    Boolean(access && access.canRequestReviewers !== false),
    known,
    details,
    ({ item }) => item && reviewersInDetails(item)
  )
}
