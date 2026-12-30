import type { JiraIssue, JiraSite } from '../../../../../src/shared/jira/jira-types'
import {
  getMatchingJiraSites,
  isResolvedJiraIssueMatch,
  parseJiraIssueUrl
} from '../../../../../src/shared/jira/jira-issue-url'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { jiraIssueRead } from './mobile-jira-operations'

/** Null when no matching site has the issue; throws when a site that may have it could not be read. */
export async function lookupJiraIssueByUrl(
  client: UnvalidatedRpcRequestPort,
  value: string,
  sites: readonly JiraSite[]
): Promise<JiraIssue | null> {
  const parsed = parseJiraIssueUrl(value)
  if (!parsed) {
    return null
  }
  const failures: unknown[] = []
  for (const site of getMatchingJiraSites(parsed, sites)) {
    // Another connected account for this origin may have access.
    const issue = await jiraIssueRead
      .request(client, { key: parsed.issueKey, siteId: site.id })
      .then((reply) => jiraIssueRead.interpret(reply))
      .catch((error: unknown) => {
        failures.push(error)
        return null
      })
    if (issue && isResolvedJiraIssueMatch(site, issue)) {
      return issue
    }
  }
  if (failures.length > 0) {
    throw failures[0]
  }
  return null
}
