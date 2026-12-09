import { LINEAR_ATTACHMENTS_CAP } from '../../../shared/linear/agent-access'
import type { LinearIssue, LinearIssueLinkedPullRequest } from '../../../shared/linear/issue-types'
import type { LinearClientForWorkspace } from '../accounts/linear-account-client'
import { isAuthError } from '../accounts/linear-account-client'
import { ATTACHMENTS_QUERY, ISSUE_QUERY } from './context/issue-context-graphql'
import { readConnectionPages, type LinearConnection } from './context/linear-connection-pages'
import type { LinearIssueNode, LinearRawVariables } from './linear-issue-query-documents'
import { mapRawIssueForWorkspace } from './linear-issue-query-support'
import { mapLinearLinkedPullRequests } from './linear-linked-pull-request-attachments'
import { loadLinearSdk } from '../requests/linear-sdk'

type LinearAttachmentNode = { id: string; title: string; url: string; subtitle?: string | null }
type LinearIssueDetailNode = LinearIssueNode & {
  children?: { nodes?: NonNullable<LinearIssue['subIssues']> } | null
  attachments?: LinearConnection<LinearAttachmentNode>
}
type LinearIssueDetailResponse = { issue?: LinearIssueDetailNode | null }
type LinearAttachmentsResponse = {
  issue?: { attachments?: LinearConnection<LinearAttachmentNode> } | null
}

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
      ? await readLinkedPullRequests(entry, issue.id, issue.attachments)
      : undefined
  }
}

// PRs can sit behind a first page of Slack, Sentry or doc links, so read on up to the agent read's cap.
async function readLinkedPullRequests(
  entry: LinearClientForWorkspace,
  issueId: string,
  firstPage: NonNullable<LinearConnection<LinearAttachmentNode>>
): Promise<LinearIssueLinkedPullRequest[]> {
  const nodes = firstPage.nodes ?? []
  const after = firstPage.pageInfo?.endCursor
  if (!firstPage.pageInfo?.hasNextPage || !after) {
    return mapLinearLinkedPullRequests(nodes)
  }
  try {
    const rest = await readConnectionPages(
      LINEAR_ATTACHMENTS_CAP - nodes.length,
      async (page) => {
        const result = await entry.client.client.rawRequest<
          LinearAttachmentsResponse,
          LinearRawVariables
        >(ATTACHMENTS_QUERY, { id: issueId, ...page })
        return result.data?.issue?.attachments ?? null
      },
      { after }
    )
    return mapLinearLinkedPullRequests([...nodes, ...rest.nodes])
  } catch (error) {
    if (isAuthError(error)) {
      throw error
    }
    // Later pages are best effort; the PRs on the first page still show.
    return mapLinearLinkedPullRequests(nodes)
  }
}
