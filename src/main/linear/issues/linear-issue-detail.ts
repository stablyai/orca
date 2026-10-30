import type { LinearIssue } from '../../../shared/linear/issue-types'
import type { LinearClientForWorkspace } from '../accounts/linear-account-client'
import { isAuthError } from '../accounts/linear-account-client'
import { ISSUE_QUERY } from './context/issue-context-graphql'
import type { LinearIssueNode, LinearRawVariables } from './linear-issue-query-documents'
import { mapRawIssueForWorkspace } from './linear-issue-query-support'
import { mapLinearLinkedPullRequests } from './linear-issue-mapping'
import { loadLinearSdk } from '../requests/linear-sdk'

type LinearIssueDetailNode = LinearIssueNode & {
  children?: { nodes?: NonNullable<LinearIssue['subIssues']> } | null
  attachments?: {
    nodes?: { id: string; title: string; url: string; subtitle?: string | null }[]
  } | null
}
type LinearIssueDetailResponse = { issue?: LinearIssueDetailNode | null }

const OPTIONAL_RELATIONS = {
  state: true,
  team: true,
  assignee: true,
  project: true,
  labels: true,
  children: true,
  attachments: true
}

function isOptionalRelation(field: string | undefined): field is keyof typeof OPTIONAL_RELATIONS {
  return field !== undefined && Object.hasOwn(OPTIONAL_RELATIONS, field)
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
    subIssues: issue.children?.nodes,
    linkedPullRequests: issue.attachments?.nodes
      ? mapLinearLinkedPullRequests(issue.attachments.nodes)
      : undefined
  }
}
