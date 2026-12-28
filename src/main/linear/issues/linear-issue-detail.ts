import { LINEAR_CHILDREN_NODE_CAP } from '#shared/linear/agent-access'
import type { LinearIssue, LinearIssueChildSummary } from '#shared/linear/issue-types'
import type { LinearClientForWorkspace } from '../accounts/linear-account-client'
import { isAuthError } from '../accounts/linear-account-client'
import { DRAWER_CHILDREN_QUERY, ISSUE_QUERY } from './context/issue-context-graphql'
import { readConnectionPages, type LinearConnection } from './context/linear-connection-pages'
import type { LinearIssueNode, LinearRawVariables } from './linear-issue-query-documents'
import { mapRawIssueForWorkspace } from './linear-issue-query-support'
import { loadLinearSdk } from '../requests/linear-sdk'

type IssueChildren = { children?: LinearConnection<LinearIssueChildSummary> }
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

async function readSubIssues(
  { client }: LinearClientForWorkspace,
  id: string,
  firstPage: IssueChildren['children']
): Promise<LinearIssueChildSummary[] | undefined> {
  if (!firstPage?.nodes) {
    return undefined
  }
  // Why: collected per page so a later-page failure still returns the pages already read.
  const subIssues: LinearIssueChildSummary[] = []
  try {
    await readConnectionPages(LINEAR_CHILDREN_NODE_CAP, async (page) => {
      const connection = page.after
        ? (
            await client.client.rawRequest<{ issue?: IssueChildren | null }, LinearRawVariables>(
              DRAWER_CHILDREN_QUERY,
              { id, ...page }
            )
          ).data?.issue?.children
        : firstPage
      subIssues.push(...(connection?.nodes ?? []))
      return connection
    })
  } catch (error) {
    client.options.signal?.throwIfAborted()
    if (isAuthError(error)) {
      throw error
    }
    console.warn('[linear] reading more sub-issues failed:', error)
  }
  return subIssues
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
    if (
      !(error instanceof loadLinearSdk().LinearError) ||
      isAuthError(error) ||
      error.errors?.some(({ type }) => type === 'AuthenticationError') ||
      error.status !== 200 ||
      !error.errors?.length ||
      !error.errors.every(({ path }) => path?.[0] === 'issue' && isOptionalRelation(path[1]))
    ) {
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
