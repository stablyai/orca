import { jiraSearchIssuesForTarget } from '@/runtime/jira/runtime-jira-client'
import {
  jiraListProjectsForTarget,
  jiraStatusForTarget
} from '@/runtime/jira/runtime-jira-project-client'
import { getJiraAccountLabel } from '@/lib/work-items/jira/jira-account-label'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '../../../../shared/work-items/task-source-context'
import { searchJiraIssuesByKeyOrText } from '../../../../shared/jira/jira-issue-input-search'
import { isBareJiraIssueNumber } from '../../../../shared/jira/jira-search-input-jql'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { searchScopedTaskPageJiraIssues } from '../task-page/jira/listing/task-page-jira-scoped-search'
import { bindTaskPageJiraItemSourceContext } from '../task-page/jira/task-page-jira-item-source-context'
import { makeCmdJTaskSearchResult, type CmdJTaskSearchResult } from './task-search-results'

export async function searchJira(
  source: TaskSourceContext,
  target: RuntimeClientTarget,
  query: string,
  limit: number,
  signal: AbortSignal,
  initialRepoId: string | null,
  hostLabel: string
): Promise<CmdJTaskSearchResult[]> {
  const status = await jiraStatusForTarget(target, signal)
  if (signal.aborted || !status.connected) {
    return []
  }
  const siteId = status.selectedSiteId ?? status.activeSiteId ?? undefined
  const search = (jql: string, searchSiteId?: string) =>
    jiraSearchIssuesForTarget(target, jql, limit, searchSiteId ?? siteId, signal)
  const projects = isBareJiraIssueNumber(query)
    ? await waitForPromiseWithSignal(
        jiraListProjectsForTarget(target, siteId).catch(() => []),
        signal
      )
    : null
  const issues = projects
    ? (
        await searchScopedTaskPageJiraIssues(
          query,
          search,
          'input',
          false,
          null,
          projects,
          siteId ?? null,
          limit
        )
      ).issues
    : await searchJiraIssuesByKeyOrText(query, search)
  return issues.flatMap((issue) => {
    const itemSource =
      bindTaskPageJiraItemSourceContext({
        issue,
        sites: status.sites ?? [],
        sourceContext: source
      }) ??
      normalizeTaskSourceContext({
        ...source,
        providerIdentity: { provider: 'jira', siteId: issue.siteId ?? null, siteUrl: null },
        accountLabel: getJiraAccountLabel(status.viewer)
      })
    return itemSource
      ? [
          makeCmdJTaskSearchResult(
            { provider: 'jira', issue },
            itemSource,
            initialRepoId,
            hostLabel
          )
        ]
      : []
  })
}
