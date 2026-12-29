import type {
  JiraIssue,
  JiraIssueFilter,
  JiraSiteSelection
} from '../../../../../src/shared/jira/jira-types'
import {
  searchJiraIssuesByInput,
  type JiraInputSearchResult
} from '../../../../../src/shared/jira/jira-issue-input-search'
import { buildJiraTextMatchJql } from '../../../../../src/shared/jira/jira-search-input-jql'
import { translate } from '../../../i18n/mobile-i18n'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { toJiraDetailComments } from './jira-mobile-issue-read'
import {
  jiraIssueCommentsRead,
  jiraIssueListRead,
  jiraIssueRead,
  jiraIssueSearchRead
} from './mobile-jira-operations'

export const JIRA_TASK_LIMIT = 50

const DETAIL_TIMEOUT_MS = 30_000

// Everyone's finished issues; the host's `done` preset lists only yours. Older Jira Server lacks statusCategory.
const DONE_JQL = [
  'statusCategory = Done ORDER BY created DESC',
  'resolution IS NOT EMPTY ORDER BY created DESC'
] as const

const markUncategorizedDone = (issue: JiraIssue): JiraIssue =>
  issue.status.categoryKey === 'undefined'
    ? { ...issue, status: { ...issue.status, categoryKey: 'done' } }
    : issue

// A search replaces the selected preset, matching desktop.
export async function fetchJiraTaskIssues(
  client: UnvalidatedRpcRequestPort,
  args: { query: string; filter: JiraIssueFilter; siteId: JiraSiteSelection | null }
): Promise<JiraInputSearchResult> {
  const query = args.query.trim()
  const search = async (jql: string) => [
    ...jiraIssueSearchRead.interpret(
      await jiraIssueSearchRead.request(client, {
        jql,
        limit: JIRA_TASK_LIMIT,
        siteId: args.siteId ?? undefined
      })
    )
  ]
  // The Issues tab lists one state, so text matches in the other must not use up the limit.
  const searchInput = async (jql: string) => {
    if (jql !== buildJiraTextMatchJql(query)) {
      return search(jql)
    }
    const state = args.filter === 'done' ? 'statusCategory = Done' : 'statusCategory != Done'
    const inState = search(`${state} AND ${jql}`).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes('statusCategory')) {
        return search(jql)
      }
      throw error
    })
    if (args.siteId !== 'all') {
      return inState
    }
    // The host hides one site's error, so a site too old for statusCategory needs the plain search.
    const plain = search(jql)
    const [issues, anyState] = await Promise.all([
      inState.catch(() => plain),
      plain.catch(() => [])
    ])
    const found = new Set(issues.map((issue) => issue.url))
    return [...issues, ...anyState.filter((issue) => !found.has(issue.url))]
  }
  if (!query && args.filter === 'done') {
    const issues = await search(DONE_JQL[0]).catch(async (error: unknown) => {
      if (error instanceof Error && error.message.includes('statusCategory')) {
        return (await search(DONE_JQL[1])).map(markUncategorizedDone)
      }
      throw error
    })
    return { issues, jqlRejection: null }
  }
  const { issues, jqlRejection } = query
    ? await searchJiraIssuesByInput(query, searchInput)
    : {
        issues: jiraIssueListRead.interpret(
          await jiraIssueListRead.request(client, {
            filter: args.filter,
            limit: JIRA_TASK_LIMIT,
            siteId: args.siteId ?? undefined
          })
        ),
        jqlRejection: null
      }
  return {
    issues: [...issues].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    jqlRejection
  }
}

export async function fetchJiraIssueDetail(
  client: UnvalidatedRpcRequestPort,
  args: { key: string; siteId?: string }
): Promise<{ issue: JiraIssue; comments: ReturnType<typeof toJiraDetailComments> }> {
  const params = { key: args.key, siteId: args.siteId }
  const [issueReply, commentsReply] = await Promise.all([
    jiraIssueRead.request(client, params, { timeoutMs: DETAIL_TIMEOUT_MS }),
    jiraIssueCommentsRead
      .request(client, params, { timeoutMs: DETAIL_TIMEOUT_MS })
      .catch(() => null)
  ])
  const issue = jiraIssueRead.interpret(issueReply)
  if (!issue) {
    throw new Error(translate('tasks.itemDetail.notFound', 'Details not found'))
  }
  let comments: ReturnType<typeof toJiraDetailComments> = []
  try {
    if (commentsReply) {
      const decoded = jiraIssueCommentsRead.interpret(commentsReply)
      comments = toJiraDetailComments(decoded.accepted ? decoded.value : [])
    }
  } catch {
    // Optional comments must not hide a readable issue.
  }
  return { issue, comments }
}
