import type { LinearIssue, LinearIssueChildSummary } from '#shared/linear/issue-types'
import type { LinearClientForWorkspace } from '../accounts/linear-account-client'
import { isAuthError } from '../accounts/linear-account-client'
import {
  LinearError,
  RateLimitedLinearError,
  type LinearGraphQLError
} from '../requests/linear-graphql-errors'
import { DRAWER_CHILDREN_QUERY, ISSUE_QUERY } from './context/issue-context-graphql'
import { LinearAgentAccessError } from './context/linear-access-errors'
import {
  linearConnectionHasNextPage,
  type LinearConnection
} from './context/linear-connection-pages'
import type { LinearIssueNode, LinearRawVariables } from './linear-issue-query-documents'
import { mapRawIssueForWorkspace } from './linear-issue-query-support'

type IssueChildren = {
  children?: LinearConnection<LinearIssueChildSummary>
}
type LinearIssueDetailNode = LinearIssueNode & IssueChildren
type LinearIssueDetailResponse = { issue?: LinearIssueDetailNode | null }

const OPTIONAL_RELATIONS = {
  state: true,
  team: true,
  assignee: true,
  project: true,
  labels: true,
  children: true
}

function isOptionalRelation(field: string | undefined): field is keyof typeof OPTIONAL_RELATIONS {
  return field !== undefined && Object.hasOwn(OPTIONAL_RELATIONS, field)
}

function isOptionalRelationError(
  error: unknown,
  relation?: keyof typeof OPTIONAL_RELATIONS
): error is LinearError & { errors: LinearGraphQLError[] } {
  return (
    error instanceof LinearError &&
    !isAuthError(error) &&
    error.status === 200 &&
    !!error.errors?.length &&
    error.errors.every(
      ({ path, type }) =>
        type !== 'AuthenticationError' &&
        path?.[0] === 'issue' &&
        isOptionalRelation(path[1]) &&
        (relation === undefined || path[1] === relation)
    )
  )
}

async function readSubIssues(
  entry: LinearClientForWorkspace,
  id: string,
  firstPage: IssueChildren['children']
): Promise<LinearIssueChildSummary[] | undefined> {
  const children = new Map<string, LinearIssueChildSummary>()
  const seenCursors = new Set<string>()
  let page = firstPage
  try {
    while (page?.nodes) {
      const hasNext = linearConnectionHasNextPage(page)
      const after = page.pageInfo?.endCursor
      if (page.nodes.length === 0) {
        return hasNext ? undefined : [...children.values()]
      }
      if (after && seenCursors.has(after)) {
        return undefined
      }
      for (const child of page.nodes) {
        if (!children.has(child.id)) {
          children.set(child.id, child)
        }
      }
      if (!hasNext) {
        return [...children.values()]
      }
      if (!after) {
        return undefined
      }
      seenCursors.add(after)
      const result = await entry.client.client.rawRequest<
        { issue?: IssueChildren | null },
        LinearRawVariables
      >(DRAWER_CHILDREN_QUERY, { id, after })
      page = result.data?.issue?.children
    }
    return undefined
  } catch (error) {
    if (error instanceof LinearError && !isAuthError(error)) {
      const { cause, status } = error
      if (
        cause instanceof Error &&
        (cause.name === 'AbortError' || cause.name === 'TimeoutError')
      ) {
        throw cause
      }
      if (error instanceof RateLimitedLinearError || status === undefined || status >= 500) {
        return undefined
      }
    }
    if (
      (error instanceof LinearAgentAccessError && error.code === 'linear_partial') ||
      isOptionalRelationError(error, 'children')
    ) {
      return undefined
    }
    throw error
  }
}

export async function readLinearIssueDetail(
  entry: LinearClientForWorkspace,
  id: string
): Promise<LinearIssue | null> {
  let issue: LinearIssueDetailNode | null | undefined
  try {
    const result = await entry.client.client.rawRequest<
      LinearIssueDetailResponse,
      LinearRawVariables
    >(ISSUE_QUERY, { id, includeDrawerFields: true })
    issue = result.data?.issue
  } catch (error) {
    if (!isOptionalRelationError(error)) {
      throw error
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SDK partial data uses this request's selected provider schema.
    const data = error.data as LinearIssueDetailResponse | undefined
    issue = data?.issue && { ...data.issue }
    if (issue) {
      // Keep the former SDK mapper's whole-relation failure isolation.
      for (const { path } of error.errors) {
        const field = path?.[1]
        if (isOptionalRelation(field)) {
          delete issue[field]
        }
      }
    }
  }
  if (!issue) {
    return null
  }
  return {
    ...mapRawIssueForWorkspace(entry, issue),
    updatedAt: new Date(issue.updatedAt).toISOString(),
    subIssues: await readSubIssues(entry, id, issue.children)
  }
}
