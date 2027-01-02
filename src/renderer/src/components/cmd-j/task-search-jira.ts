import { jiraSearchIssuesForTarget } from '@/runtime/jira/runtime-jira-client'
import {
  jiraListProjectsForTarget,
  jiraStatusForTarget
} from '@/runtime/jira/runtime-jira-project-client'
import { getJiraAccountLabel } from '@/lib/work-items/jira/jira-account-label'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import { searchJiraIssuesByKeyOrText } from '#shared/jira/jira-issue-input-search'
import { buildJiraTextMatchJql, isBareJiraIssueNumber } from '#shared/jira/jira-search-input-jql'
import { isJiraAccessRefused } from '#shared/jira/jira-site-access'
import type { JiraIssue, JiraSiteSelection } from '#shared/jira/jira-types'
import { sortByUpdatedAtDescending } from '#shared/collections/updated-at-order'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { searchScopedTaskPageJiraIssues } from '../task-page/jira/listing/task-page-jira-scoped-search'
import { bindTaskPageJiraItemSourceContext } from '../task-page/jira/task-page-jira-item-source-context'
import { makeCmdJTaskSearchResult, type CmdJTaskSearchResult } from './task-search-results'

/** Fails only when every site fails, as the host does for 'all'. */
async function readJiraSites<T>(
  siteIds: readonly (JiraSiteSelection | undefined)[],
  read: (siteId: JiraSiteSelection | undefined) => Promise<T[]>
): Promise<T[]> {
  const results = await Promise.allSettled(siteIds.map(read))
  const failure = results.find((result) => result.status === 'rejected')
  if (failure && results.every((result) => result.status === 'rejected')) {
    throw failure.reason
  }
  return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
}

export async function searchJira(
  source: TaskSourceContext,
  target: RuntimeClientTarget,
  query: string,
  limit: number,
  signal: AbortSignal,
  initialRepoId: string | null,
  hostLabel: string,
  onPartialResults?: (results: CmdJTaskSearchResult[]) => void
): Promise<CmdJTaskSearchResult[]> {
  const status = await jiraStatusForTarget(target, signal)
  const sites = status.sites ?? []
  const siteId = status.selectedSiteId ?? status.activeSiteId ?? undefined
  if (signal.aborted || !status.connected || isJiraAccessRefused(sites, siteId)) {
    return []
  }
  // The host reads every saved site for 'all', so name the usable ones once Jira refused a login.
  const readSiteIds =
    siteId === 'all' && sites.some((site) => site.accessRefused)
      ? sites.filter((site) => !site.accessRefused).map((site) => site.id)
      : [siteId]
  const search = async (jql: string, searchSiteId?: string): Promise<JiraIssue[]> => {
    const siteIds = searchSiteId ? [searchSiteId] : readSiteIds
    const issues = await readJiraSites(siteIds, (id) =>
      jiraSearchIssuesForTarget(target, jql, limit, id, signal).then(({ items }) => items)
    )
    return siteIds.length > 1 ? sortByUpdatedAtDescending(issues).slice(0, limit) : issues
  }
  const numberSuffix = isBareJiraIssueNumber(query) ? `-${query.trim()}` : null
  const toResults = (issues: JiraIssue[]): CmdJTaskSearchResult[] =>
    issues.flatMap((issue) => {
      const itemSource =
        bindTaskPageJiraItemSourceContext({
          issue,
          sites,
          sourceContext: source
        }) ??
        normalizeTaskSourceContext({
          ...source,
          providerIdentity: { provider: 'jira', siteId: issue.siteId ?? null, siteUrl: null },
          accountLabel: getJiraAccountLabel(status.viewer)
        })
      return itemSource
        ? [
            {
              ...makeCmdJTaskSearchResult(
                { provider: 'jira', issue },
                itemSource,
                initialRepoId,
                hostLabel
              ),
              matchesIssueNumber: numberSuffix !== null && issue.key.endsWith(numberSuffix)
            }
          ]
        : []
    })
  if (!numberSuffix) {
    return toResults(await searchJiraIssuesByKeyOrText(query, search))
  }
  const textJql = buildJiraTextMatchJql(query)
  const textIssues = search(textJql)
  // The scoped search below awaits the same promise and reports its failure.
  void textIssues.then(
    (issues) => onPartialResults?.(toResults(issues)),
    () => {}
  )
  const projects = await waitForPromiseWithSignal(
    readJiraSites(readSiteIds, (id) => jiraListProjectsForTarget(target, id)).catch(() => []),
    signal
  )
  const { issues } = await searchScopedTaskPageJiraIssues(
    query,
    (jql, searchSiteId) => (jql === textJql ? textIssues : search(jql, searchSiteId)),
    'input',
    false,
    null,
    projects,
    siteId ?? null,
    limit
  )
  return toResults(issues)
}
