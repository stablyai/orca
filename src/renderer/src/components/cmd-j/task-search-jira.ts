import { jiraSearchIssuesForTarget } from '@/runtime/jira/runtime-jira-client'
import { jiraStatusForTarget } from '@/runtime/jira/runtime-jira-project-client'
import { getJiraAccountLabel } from '@/lib/work-items/jira/jira-account-label'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '../../../../shared/work-items/task-source-context'
import { searchJiraIssuesByKeyOrText } from '../../../../shared/jira/jira-issue-input-search'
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
  const status = await jiraStatusForTarget(target)
  if (signal.aborted || !status.connected) {
    return []
  }
  const siteId = status.selectedSiteId ?? status.activeSiteId ?? undefined
  const issues = await searchJiraIssuesByKeyOrText(query, (jql) =>
    jiraSearchIssuesForTarget(target, jql, limit, siteId, signal)
  )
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
