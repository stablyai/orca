import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  JiraCreateIssueArgs,
  JiraCreateIssueResult,
  JiraUser
} from '../../../../shared/jira/jira-types'
import {
  JIRA_USER_FIELDS_RUNTIME_CAPABILITY,
  JIRA_USER_FIELDS_UPDATE_REQUIRED_MESSAGE
} from '../../../../shared/jira/jira-detail-capabilities'
import {
  assertRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from '../rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { isRuntimeProviderSearchQueryWithinLimit } from '../issue-search/runtime-provider-search-bounds'
import { rowLessSourceTarget } from '../hosts/selection/default-creation-host'
import type { RowLessSource as RuntimeJiraSettings } from '../hosts/selection/default-creation-host'

export async function jiraCreateIssue(
  settings: RuntimeJiraSettings,
  args: JiraCreateIssueArgs
): Promise<JiraCreateIssueResult> {
  const target = rowLessSourceTarget(settings)
  if (target.kind === 'environment' && (args.userFieldKeys?.length ?? 0) > 0) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      JIRA_USER_FIELDS_RUNTIME_CAPABILITY,
      JIRA_USER_FIELDS_UPDATE_REQUIRED_MESSAGE,
      30_000
    )
  }
  return target.kind === 'environment'
    ? callRuntimeRpc<JiraCreateIssueResult>(target, 'jira.createIssue', args, { timeoutMs: 30_000 })
    : window.api.jira.createIssue(args)
}

export async function jiraListAssignableUsers(
  settings: RuntimeJiraSettings,
  key: string,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  return jiraListAssignableUsersForTarget(rowLessSourceTarget(settings), key, query, siteId)
}

export async function jiraListAssignableUsersForTarget(
  target: RuntimeClientTarget,
  key: string,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
    return []
  }
  const args = { mediaFormat: 'reference' as const, key, query, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc<JiraUser[]>(target, 'jira.listAssignableUsers', args, { timeoutMs: 30_000 })
    : window.api.jira.listAssignableUsers(args)
}

// Remote hosts lack project search; use their capability-gated site search.
export async function jiraListAssignableUsersForProject(
  settings: RuntimeJiraSettings,
  projectIdOrKey: string,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
    return []
  }
  const target = rowLessSourceTarget(settings)
  if (target.kind === 'environment') {
    return jiraSearchUsers(settings, query, siteId)
  }
  return window.api.jira.listAssignableUsersForProject({
    mediaFormat: 'reference',
    projectIdOrKey,
    query,
    siteId: siteId ?? undefined
  })
}

export async function jiraSearchUsers(
  settings: RuntimeJiraSettings,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  return jiraSearchUsersForTarget(rowLessSourceTarget(settings), query, siteId)
}

export async function jiraSearchUsersForTarget(
  target: RuntimeClientTarget,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
    return []
  }
  if (
    target.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      JIRA_USER_FIELDS_RUNTIME_CAPABILITY,
      30_000
    ))
  ) {
    return []
  }
  const args = { mediaFormat: 'reference' as const, query, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc<JiraUser[]>(target, 'jira.searchUsers', args, { timeoutMs: 30_000 })
    : window.api.jira.searchUsers(args)
}
