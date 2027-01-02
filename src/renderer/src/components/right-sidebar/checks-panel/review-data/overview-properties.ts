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

/** Null when a team was asked: the details only say so, not which one. */
function reviewersInDetails(item: GitHubWorkItemDetails['item']): HostedReviewReviewer[] | null {
  if (item.hasTeamReviewRequests) {
    return null
  }
  const people = new Map<string, HostedReviewReviewer>()
  for (const { login, state, avatarUrl } of item.latestReviews ?? []) {
    people.set(login.toLowerCase(), {
      kind: 'user',
      login,
      avatarUrl: avatarUrl ?? '',
      requested: false,
      state: isReviewState(state) ? state : 'COMMENTED'
    })
  }
  for (const { login, avatarUrl } of item.reviewRequests ?? []) {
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
 * Null leaves the row out. An older server, or a list too long to read whole, leaves `list` absent:
 * GitHub's details then still show the values, but a partial list is never offered for editing.
 */
function overviewProperty<T>(
  permissions: Permissions,
  list: T[] | undefined,
  canEdit: boolean,
  details: SidebarDetailState<SidebarReviewersData>,
  inDetails: (data: SidebarReviewersData) => T[] | null
): OverviewProperty<T> | null {
  if (!permissions.access) {
    return {
      state: permissions.error
        ? { status: 'error', message: permissions.errorMessage }
        : { status: 'loading' },
      canEdit: false,
      fromDetails: false
    }
  }
  if (list) {
    return { state: loaded(list), canEdit, fromDetails: false }
  }
  if (details.status !== 'loaded') {
    return { state: details, canEdit: false, fromDetails: true }
  }
  const data = details.data.item ? inDetails(details.data) : null
  return data && { state: loaded(data), canEdit: false, fromDetails: true }
}

export function overviewLabels(
  permissions: Permissions,
  details: SidebarDetailState<SidebarReviewersData>
): OverviewProperty<HostedReviewLabel> | null {
  const known = permissions.access === 'legacy' ? null : permissions.access
  return overviewProperty(
    permissions,
    known?.labels,
    Boolean(known?.canEditLabels),
    details,
    labelsInDetails
  )
}

export function overviewReviewers(
  permissions: Permissions,
  details: SidebarDetailState<SidebarReviewersData>
): OverviewProperty<HostedReviewReviewer> | null {
  const known = permissions.access === 'legacy' ? null : permissions.access
  return overviewProperty(
    permissions,
    known?.reviewers,
    // Null means GitHub didn't say; a save it refuses then says why.
    Boolean(known && known.canRequestReviewers !== false),
    details,
    ({ item }) => item && reviewersInDetails(item)
  )
}
