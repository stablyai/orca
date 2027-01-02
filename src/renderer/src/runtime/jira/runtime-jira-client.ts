import {
  JIRA_STATUS_FILTER_RUNTIME_CAPABILITY,
  JIRA_STATUS_FILTER_UPDATE_REQUIRED
} from '#shared/jira/jira-quick-filters'
import type {
  JiraCollectionResult,
  JiraConnectArgs,
  JiraConnectionStatus,
  JiraCreateField,
  JiraIssue,
  JiraIssueFilter,
  JiraIssueListFilters,
  JiraIssueType,
  JiraProject,
  JiraProjectStatusOrder,
  JiraSiteSelection
} from '#shared/jira/jira-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { searchLocalJiraIssues } from './local-jira-search-cancellation'
import { assertRuntimeEnvironmentCapability } from '../rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import type { IntegrationHostWritePin } from '../rpc/environment-revisions/runtime-environment-revision'
import { clearJiraImageCache } from './runtime-jira-image-cache'
import { isRuntimeProviderSearchQueryWithinLimit } from '../issue-search/runtime-provider-search-bounds'
import { rowLessSourceTarget } from '../hosts/selection/default-creation-host'
import type { RowLessSource as RuntimeJiraSettings } from '../hosts/selection/default-creation-host'
import { parseJiraConnectionStatus } from './runtime-jira-connection-status'
import {
  captureJiraTargetRevision,
  invalidateInFlightJiraReads,
  isSameJiraTargetRevision,
  jiraListProjectsForTarget,
  jiraStatusForTarget
} from './runtime-jira-project-client'

import { jiraGetIssueForTarget } from './runtime-jira-detail-client'

import { JIRA_CURRENT_SPRINT_RUNTIME_CAPABILITY } from '#shared/jira/jira-detail-capabilities'

import type { JiraConnectResult } from '#shared/rpc-contract/jira/jira-rpc-results'
import { translate } from '@/i18n/i18n'

export async function jiraStatus(settings: RuntimeJiraSettings): Promise<JiraConnectionStatus> {
  return jiraStatusForTarget(rowLessSourceTarget(settings))
}

export async function jiraConnectForTarget(
  target: RuntimeClientTarget,
  args: JiraConnectArgs,
  pin?: IntegrationHostWritePin
): Promise<JiraConnectResult> {
  const revision = captureJiraTargetRevision(target, pin)
  const result =
    target.kind === 'environment'
      ? await callRuntimeRpc(target, 'jira.connect', args, {
          timeoutMs: 30_000,
          ...pin
        })
      : await window.api.jira.connect(args)
  if (result.ok && isSameJiraTargetRevision(target, revision)) {
    invalidateInFlightJiraReads(target)
  }
  return result
}

export async function jiraConnect(
  settings: RuntimeJiraSettings,
  args: JiraConnectArgs
): Promise<JiraConnectResult> {
  return jiraConnectForTarget(rowLessSourceTarget(settings), args)
}

export async function jiraDisconnectForTarget(
  target: RuntimeClientTarget,
  siteId?: string | null,
  pin?: IntegrationHostWritePin
): Promise<void> {
  const revision = captureJiraTargetRevision(target, pin)
  const params = siteId ? { siteId } : undefined
  await (target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.disconnect', params, { timeoutMs: 15_000, ...pin })
    : window.api.jira.disconnect(params))
  if (isSameJiraTargetRevision(target, revision)) {
    invalidateInFlightJiraReads(target)
    clearJiraImageCache(target.kind === 'environment' ? target.environmentId : 'local')
  }
}

export async function jiraDisconnect(
  settings: RuntimeJiraSettings,
  siteId?: string | null
): Promise<void> {
  return jiraDisconnectForTarget(rowLessSourceTarget(settings), siteId)
}

export async function jiraSelectSite(
  settings: RuntimeJiraSettings,
  siteId: JiraSiteSelection
): Promise<JiraConnectionStatus> {
  const target = rowLessSourceTarget(settings)
  const revision = captureJiraTargetRevision(target)
  const raw =
    target.kind === 'environment'
      ? await callRuntimeRpc<unknown>(target, 'jira.selectSite', { siteId }, { timeoutMs: 15_000 })
      : await window.api.jira.selectSite({ siteId })
  if (isSameJiraTargetRevision(target, revision)) {
    invalidateInFlightJiraReads(target)
  }
  return parseJiraConnectionStatus(raw)
}

export async function jiraTestConnectionForTarget(
  target: RuntimeClientTarget,
  siteId?: string | null,
  pin?: IntegrationHostWritePin
): Promise<JiraConnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.testConnection', siteId ? { siteId } : undefined, {
        timeoutMs: 30_000,
        ...pin
      })
    : window.api.jira.testConnection(siteId ? { siteId } : undefined)
}

export async function jiraTestConnection(
  settings: RuntimeJiraSettings,
  siteId?: string | null
): Promise<JiraConnectResult> {
  return jiraTestConnectionForTarget(rowLessSourceTarget(settings), siteId)
}

/** Hosts answer a plain array when failures were not asked for, and older ones always do. */
function toJiraCollection(
  reply: JiraIssue[] | JiraCollectionResult<JiraIssue>
): JiraCollectionResult<JiraIssue> {
  if (Array.isArray(reply)) {
    return { items: reply }
  }
  if (
    !Array.isArray(reply?.items) ||
    (reply.errors !== undefined && !Array.isArray(reply.errors))
  ) {
    throw new Error('Jira issues could not be read from the host reply.')
  }
  return reply
}

export async function jiraSearchIssuesForTarget(
  target: RuntimeClientTarget,
  jql: string,
  limit?: number,
  siteId?: JiraSiteSelection | null,
  signal?: AbortSignal,
  reportUnreadableSites?: true
): Promise<JiraCollectionResult<JiraIssue>> {
  if (!isRuntimeProviderSearchQueryWithinLimit(jql)) {
    return { items: [] }
  }
  const args = { jql, limit, siteId: siteId ?? undefined, reportUnreadableSites }
  if (target.kind === 'environment') {
    return callRuntimeRpc(target, 'jira.searchIssues', args, {
      timeoutMs: 30_000,
      signal
    }).then(toJiraCollection)
  }
  return (signal ? searchLocalJiraIssues(args, signal) : window.api.jira.searchIssues(args)).then(
    toJiraCollection
  )
}

export async function jiraListIssuesForTarget(
  target: RuntimeClientTarget,
  filter?: JiraIssueFilter,
  limit?: number,
  siteId?: JiraSiteSelection | null,
  filters?: JiraIssueListFilters,
  reportUnreadableSites?: true
): Promise<JiraCollectionResult<JiraIssue>> {
  const args = {
    filter,
    limit,
    siteId: siteId ?? undefined,
    ...(filters ? { filters } : {}),
    reportUnreadableSites
  }
  if (target.kind === 'environment') {
    if (filters?.currentSprint) {
      await assertRuntimeEnvironmentCapability(
        target.environmentId,
        JIRA_CURRENT_SPRINT_RUNTIME_CAPABILITY,
        translate(
          'auto.runtime.jira.currentSprintNeedsUpdate',
          'Update the remote Orca server to filter preset issues by current sprint.'
        )
      )
    }
    if (filters?.statuses?.length) {
      await assertRuntimeEnvironmentCapability(
        target.environmentId,
        JIRA_STATUS_FILTER_RUNTIME_CAPABILITY,
        JIRA_STATUS_FILTER_UPDATE_REQUIRED,
        15_000
      )
    }
    return callRuntimeRpc(target, 'jira.listIssues', args, { timeoutMs: 30_000 }).then(
      toJiraCollection
    )
  }
  return window.api.jira.listIssues(args).then(toJiraCollection)
}

export async function jiraGetIssue(
  settings: RuntimeJiraSettings,
  key: string,
  siteId?: string | null
): Promise<JiraIssue | null> {
  return jiraGetIssueForTarget(rowLessSourceTarget(settings), key, siteId)
}

export async function jiraListProjects(
  settings: RuntimeJiraSettings,
  siteId?: JiraSiteSelection | null
): Promise<JiraProject[]> {
  return jiraListProjectsForTarget(rowLessSourceTarget(settings), siteId)
}

export async function jiraListIssueTypes(
  settings: RuntimeJiraSettings,
  projectIdOrKey: string,
  siteId?: string | null
): Promise<JiraIssueType[]> {
  const target = rowLessSourceTarget(settings)
  const args = { projectIdOrKey, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.listIssueTypes', args, { timeoutMs: 30_000 })
    : window.api.jira.listIssueTypes(args)
}

export async function jiraListCreateFields(
  settings: RuntimeJiraSettings,
  projectIdOrKey: string,
  issueTypeId: string,
  siteId?: string | null
): Promise<JiraCreateField[]> {
  const target = rowLessSourceTarget(settings)
  const args = { projectIdOrKey, issueTypeId, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.listCreateFields', args, {
        timeoutMs: 30_000
      })
    : window.api.jira.listCreateFields(args)
}

export async function jiraGetProjectStatusOrder(
  settings: RuntimeJiraSettings,
  projectKey: string,
  siteId?: string | null
): Promise<JiraProjectStatusOrder> {
  const target = rowLessSourceTarget(settings)
  const args = { projectKey, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.getProjectStatusOrder', args, {
        timeoutMs: 30_000
      })
    : window.api.jira.getProjectStatusOrder(args)
}
