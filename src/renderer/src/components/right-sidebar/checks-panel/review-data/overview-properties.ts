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
  'access' | 'error' | 'errorMessage'
>

/** One Overview row: its values, and whether they can be changed here. */
type OverviewProperty<T> = {
  state: SidebarDetailState<T[]>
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
 * One source per review, so an older copy never covers a newer answer: the permissions read, or the
 * details where the server is too old for it. An answer without the whole list leaves the row out (null).
 */
function overviewProperty<T>(
  { access, error, errorMessage }: Permissions,
  list: T[] | undefined,
  canEdit: boolean,
  details: SidebarDetailState<SidebarReviewersData>,
  inDetails: (data: SidebarReviewersData) => T[] | null
): OverviewProperty<T> | null {
  if (!access) {
    return {
      state: error ? { status: 'error', message: errorMessage } : { status: 'loading' },
      canEdit: false,
      fromDetails: false
    }
  }
  if (access !== 'legacy') {
    return list ? { state: loaded(list), canEdit, fromDetails: false } : null
  }
  if (details.status !== 'loaded') {
    return { state: details, canEdit: false, fromDetails: true }
  }
  const copy = details.data.item ? inDetails(details.data) : null
  return copy && { state: loaded(copy), canEdit: false, fromDetails: true }
}

export function overviewLabels(
  permissions: Permissions,
  details: SidebarDetailState<SidebarReviewersData>
): OverviewProperty<HostedReviewLabel> | null {
  const access = permissions.access === 'legacy' ? null : permissions.access
  return overviewProperty(
    permissions,
    access?.labels,
    Boolean(access?.canEditLabels),
    details,
    labelsInDetails
  )
}

export function overviewReviewers(
  permissions: Permissions,
  details: SidebarDetailState<SidebarReviewersData>
): OverviewProperty<HostedReviewReviewer> | null {
  const access = permissions.access === 'legacy' ? null : permissions.access
  return overviewProperty(
    permissions,
    access?.reviewers,
    // Null means GitHub didn't say; a save it refuses then says why.
    Boolean(access && access.canRequestReviewers !== false),
    details,
    ({ item }) => item && reviewersInDetails(item)
  )
}
