import {
  ITSAPLAN_LIST_LIMIT_MAX,
  type ItsaplanComment,
  type ItsaplanIssue,
  type ItsaplanIssueDetail,
  type ItsaplanIssueListQuery,
  type ItsaplanProjectMetadata
} from '#shared/itsaplan/itsaplan-types'
import {
  ItsaplanApiError,
  itsaplanRequest,
  requireItsaplanConnection,
  type ItsaplanConnection
} from './client'
import { itsaplanRequireViewerId } from './itsaplan-connection'
import {
  mapItsaplanComment,
  mapItsaplanIssue,
  type ItsaplanRawFeedItem,
  type ItsaplanRawIssue
} from './itsaplan-issue-mapping'
import { itsaplanGetProjectMetadata, resolveItsaplanProjectRef } from './itsaplan-project-queries'

const DEFAULT_LIST_LIMIT = 100
const MAX_FEED_PAGES = 10

type RawIssueHit = ItsaplanRawIssue & { archived?: boolean }
type RawIssueDetail = ItsaplanRawIssue & { projectId: number }

function projectPath(projectRef: string): string {
  return `/projects/${encodeURIComponent(projectRef)}`
}

function stateColumnIds(metadata: ItsaplanProjectMetadata, query: ItsaplanIssueListQuery) {
  const { stateTypes } = query.filters
  if (!stateTypes?.length) {
    return null
  }
  return metadata.columns.filter((c) => stateTypes.includes(c.stateType)).map((c) => c.id)
}

export async function itsaplanListIssues(query: ItsaplanIssueListQuery): Promise<ItsaplanIssue[]> {
  // One connection for every read here, so a reconnect midway cannot mix two trackers.
  const connection = await requireItsaplanConnection()
  const { appUrl } = connection.instance
  const metadata = await itsaplanGetProjectMetadata({ projectRef: query.projectRef }, connection)
  const { filters } = query
  const limit = Math.min(query.limit ?? DEFAULT_LIST_LIMIT, ITSAPLAN_LIST_LIMIT_MAX)
  const columnIds = stateColumnIds(metadata, query)
  if (columnIds?.length === 0) {
    return []
  }
  const assigneeUserId =
    filters.assignee === 'me'
      ? await itsaplanRequireViewerId(connection)
      : typeof filters.assignee === 'object'
        ? filters.assignee.userId
        : undefined
  const search = query.search?.trim()

  // The list route filters by a single column, so each state column is read on its own.
  const fetchLimit = search || filters.assignee === 'unassigned' ? ITSAPLAN_LIST_LIMIT_MAX : limit
  const listColumn = (columnId: number | undefined) =>
    itsaplanRequest<RawIssueHit[]>(`${projectPath(query.projectRef)}/issues`, {
      connection,
      query: {
        columnId,
        assigneeUserId,
        labelIds: filters.labelIds?.length ? filters.labelIds : undefined,
        limit: fetchLimit
      }
    })

  const hits = search
    ? await itsaplanRequest<RawIssueHit[]>(`${projectPath(query.projectRef)}/issues/search`, {
        connection,
        query: { q: search, limit: fetchLimit }
      })
    : columnIds && columnIds.length > 1
      ? (await Promise.all(columnIds.map((id) => listColumn(id))))
          .flat()
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id)
      : await listColumn(columnIds?.[0])

  const matches = hits
    .filter((hit) => !hit.archived)
    .filter((hit) => !columnIds || columnIds.includes(hit.columnId))
    .filter((hit) => !search || !assigneeUserId || hit.assigneeUserId === assigneeUserId)
    .filter((hit) => filters.assignee !== 'unassigned' || hit.assigneeUserId === null)
    .filter((hit) => !filters.labelIds || filters.labelIds.every((id) => hit.labelIds.includes(id)))
  // The search route takes no filters and stops at the limit, so none here may not mean none at all.
  if (search && matches.length === 0 && hits.length >= fetchLimit) {
    throw new ItsaplanApiError(
      'requestFailed',
      null,
      'Too many issues match this search. Use a more specific search.'
    )
  }
  return matches.slice(0, limit).map((hit) => mapItsaplanIssue(hit, { metadata, appUrl }))
}

type RawFeedPage = {
  items: ItsaplanRawFeedItem[]
  nextCursor: { ts: string; id: number } | null
}

// The feed pages top-level entries and appends their replies, so order is rebuilt here.
async function readAllComments(
  issueId: number,
  connection: ItsaplanConnection
): Promise<ItsaplanComment[]> {
  const comments: ItsaplanComment[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_FEED_PAGES; page += 1) {
    const feed = await itsaplanRequest<RawFeedPage>(`/issues/${issueId}/feed`, {
      connection,
      query: { filter: 'comments', order: 'asc', limit: 100, cursor }
    })
    comments.push(...feed.items.flatMap((item) => mapItsaplanComment(item) ?? []))
    if (!feed.nextCursor) {
      break
    }
    cursor = JSON.stringify(feed.nextCursor)
  }
  return comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
}

export async function itsaplanGetIssue(args: {
  issueId: number
  projectRef?: string
  expectedInstanceId?: string
}): Promise<ItsaplanIssueDetail | null> {
  const connection = await requireItsaplanConnection(args.expectedInstanceId)
  const { appUrl } = connection.instance
  let raw: RawIssueDetail
  try {
    raw = await itsaplanRequest<RawIssueDetail>(`/issues/${args.issueId}`, { connection })
  } catch (error) {
    if (error instanceof ItsaplanApiError && error.code === 'notFound') {
      return null
    }
    throw error
  }
  const projectRef = await resolveItsaplanProjectRef(raw.projectId, args.projectRef, connection)
  const metadata = await itsaplanGetProjectMetadata({ projectRef }, connection)
  const [subtaskHits, comments] = await Promise.all([
    itsaplanRequest<RawIssueHit[]>(`${projectPath(projectRef)}/issues`, {
      connection,
      query: { parentId: raw.id, limit: ITSAPLAN_LIST_LIMIT_MAX }
    }),
    readAllComments(raw.id, connection)
  ])
  return {
    ...mapItsaplanIssue(raw, { metadata, appUrl }),
    subtasks: subtaskHits.map((hit) => mapItsaplanIssue(hit, { metadata, appUrl })),
    comments
  }
}
