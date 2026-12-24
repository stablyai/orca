import { getJiraAccountLabel } from '@/lib/work-items/jira/jira-account-label'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { AppState } from '@/store/types'
import {
  getMatchingJiraSites,
  isResolvedJiraIssueMatch,
  type ParsedJiraIssueUrl
} from '../../../../../shared/jira/jira-issue-url'
import { getJiraSummaryLookupErrorCode } from '../../../../../shared/jira/jira-summary-lookup'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type {
  JiraConnectionStatus,
  JiraIssue,
  JiraSite
} from '../../../../../shared/jira/jira-types'
import { canReuseLoadedJiraStatus, type JiraSourceConnection } from './use-jira-source-connection'

const UPDATE_RUNTIME_ERROR = 'update-runtime'

export type JiraUrlSourceError =
  | 'disconnected'
  | 'site-not-connected'
  | 'read-failed'
  | typeof UPDATE_RUNTIME_ERROR

export type JiraIssueUrlResolution =
  | { kind: 'resolved'; issue: JiraIssue; boundSourceContext: TaskSourceContext | null }
  | { kind: 'choose-account'; accountChoices: JiraSite[] }
  | { kind: 'failed'; errorKind: JiraUrlSourceError; cause?: unknown }
  | { kind: 'superseded' }

/** The account among `matches` to read with: an explicit choice, then the connection's selected
 *  site, then its active one; otherwise the only match, or null when there is no single one. */
export function getPreferredSite(
  matches: JiraSite[],
  explicitSiteId: string | null,
  selectedSiteId: (string & {}) | 'all' | null | undefined,
  activeSiteId: string | null | undefined
): JiraSite | null {
  for (const siteId of [
    explicitSiteId,
    selectedSiteId === 'all' ? null : selectedSiteId,
    activeSiteId
  ]) {
    const site = matches.find((candidate) => candidate.id === siteId)
    if (site) {
      return site
    }
  }
  return matches.length === 1 ? matches[0] : null
}

export function bindJiraIssueSourceContext(
  sourceContext: TaskSourceContext,
  site: JiraSite,
  issue: JiraIssue
): TaskSourceContext | null {
  return normalizeTaskSourceContext({
    provider: 'jira',
    projectId: sourceContext.projectId,
    hostId: sourceContext.hostId,
    projectHostSetupId: sourceContext.projectHostSetupId,
    repoId: sourceContext.repoId,
    providerIdentity: {
      provider: 'jira',
      siteId: site.id,
      siteUrl: site.siteUrl,
      projectKey: issue.project.key
    },
    accountLabel: getJiraAccountLabel(site)
  })
}

/** Reads one Jira issue address against the source's host: the connection, the matching site, then
 *  the issue. Never throws; a failure comes back as `failed` with its cause. */
export async function resolveJiraIssueUrl(args: {
  parsed: ParsedJiraIssueUrl
  sourceContext: TaskSourceContext
  connection?: JiraSourceConnection | null
  force: boolean
  signal?: AbortSignal
  store: Pick<AppState, 'readJiraStatus' | 'lookupJiraIssueSummary'>
  /** Checked once the status is read; true stops the read there as `superseded`. */
  isSuperseded?: () => boolean
  pickSite: (matches: JiraSite[], status: JiraConnectionStatus) => JiraSite | null
  /** Runs right before the issue itself is read. */
  onLookupStart?: () => void
}): Promise<JiraIssueUrlResolution> {
  const { parsed, sourceContext, force } = args
  const fail = (errorKind: JiraUrlSourceError, cause?: unknown): JiraIssueUrlResolution => ({
    kind: 'failed',
    errorKind,
    ...(cause === undefined ? {} : { cause })
  })
  try {
    const parsedHost = parseExecutionHostId(sourceContext.hostId)
    if (parsedHost?.kind === 'runtime') {
      await assertRuntimeEnvironmentCapability(
        parsedHost.environmentId,
        WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
        UPDATE_RUNTIME_ERROR
      )
    }
    const status = canReuseLoadedJiraStatus(args.connection, force)
      ? args.connection.status
      : await args.store.readJiraStatus(sourceContext)
    if (args.isSuperseded?.()) {
      return { kind: 'superseded' }
    }
    if (!status.connected) {
      return fail('disconnected')
    }
    const matches = getMatchingJiraSites(parsed, status.sites ?? [])
    if (matches.length === 0) {
      return fail('site-not-connected')
    }
    const site = args.pickSite(matches, status)
    if (!site) {
      return { kind: 'choose-account', accountChoices: matches }
    }
    args.onLookupStart?.()
    const issue = await args.store.lookupJiraIssueSummary(sourceContext, parsed.issueKey, site.id, {
      force,
      signal: args.signal
    })
    if (!issue || !isResolvedJiraIssueMatch(site, issue)) {
      return fail('read-failed')
    }
    return {
      kind: 'resolved',
      issue,
      boundSourceContext: bindJiraIssueSourceContext(sourceContext, site, issue)
    }
  } catch (error) {
    const summaryCode = getJiraSummaryLookupErrorCode(error)
    const updateRequired = error instanceof Error && error.message.includes(UPDATE_RUNTIME_ERROR)
    return fail(
      updateRequired
        ? UPDATE_RUNTIME_ERROR
        : summaryCode === 'disconnected'
          ? 'disconnected'
          : 'read-failed',
      error
    )
  }
}
