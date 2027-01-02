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
 * Null when a team was asked, as the details don't say which one. Undefined when a limited read left
 * out the past reviews, or the word on teams next to requests it kept from before.
 */
function reviewersInDetails(
  item: GitHubWorkItemDetails['item']
): HostedReviewReviewer[] | null | undefined {
  const { reviewRequests, latestReviews } = item
  if (!reviewRequests || !latestReviews || item.hasTeamReviewRequests === undefined) {
    return undefined
  }
  if (item.hasTeamReviewRequests) {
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
 * Without a whole list from the permissions read, details newer than what the row shows decide: a list
 * is shown, and one that can't be named (null) leaves the row out. Without an answer (undefined) the
 * row keeps the people or labels it shows, but never an empty "none".
 */
function overviewProperty<T>(
  permissions: Permissions,
  list: T[] | undefined,
  canEdit: boolean,
  known: Known,
  details: DetailsCopy,
  inDetails: (data: SidebarReviewersData) => T[] | null | undefined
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
  const copy = newest?.item ? inDetails(newest) : undefined
  if (copy) {
    return { ...readOnly, state: loaded(copy) }
  }
  if (known && !known.empty && copy === undefined) {
    // The row keeps what it shows while it is given nothing.
    return { ...readOnly, state: { status: 'loading' } }
  }
  return known || details.state.status === 'loaded' ? null : { ...readOnly, state: details.state }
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
