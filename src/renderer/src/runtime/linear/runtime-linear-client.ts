import type { LinearIssue } from '../../../../shared/linear/issue-types'
import type { LinearConnectResult } from '../../../../shared/rpc-contract/linear/linear-rpc-results'
import type {
  LinearCollectionResult,
  LinearConnectionStatus,
  LinearWorkspaceSelection
} from '../../../../shared/linear/workspace-types'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  rowLessSourceTarget,
  type RowLessSource as RuntimeLinearSettings
} from '@/runtime/hosts/selection/default-creation-host'
import { isRuntimeProviderSearchQueryWithinLimit } from '../issue-search/runtime-provider-search-bounds'
import type { LinearIssueAttributeFilter } from '../../../../shared/linear/issue-attribute-filter'
import {
  canonicalizeLinearIssueAttributeFilter,
  isEmptyLinearIssueAttributeFilter
} from '../../../../shared/linear/issue-attribute-filter'
import {
  LINEAR_ISSUE_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY,
  LINEAR_SEARCH_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY
} from '../../../../shared/work-items/task-source-runtime-capabilities'
import { translate } from '@/i18n/i18n'

// Stores swallow ordinary read failures; rethrow typed mixed-version refusal so UI offers upgrade instead of falsely empty filtered results.
export class LinearIssueAttributeFilterUnsupportedError extends Error {
  constructor(
    message = translate(
      'auto.runtime.errors.linearFilterUpdateRequired',
      'This remote runtime must be updated to filter Linear issues.'
    )
  ) {
    super(message)
    this.name = 'LinearIssueAttributeFilterUnsupportedError'
  }
}

export function isLinearIssueAttributeFilterUnsupportedError(
  error: unknown
): error is LinearIssueAttributeFilterUnsupportedError {
  return error instanceof LinearIssueAttributeFilterUnsupportedError
}

export type LinearIssueFilter = 'assigned' | 'created' | 'all' | 'completed'
export type LinearReadOptions = { force?: boolean }

export function linearReadForce(options?: LinearReadOptions): { force: true } | {} {
  return options?.force ? { force: true } : {}
}

export function getLinearRuntimeTarget(source: RuntimeLinearSettings): RuntimeClientTarget {
  return rowLessSourceTarget(source)
}

function normalizeLinearIssueCollectionResult(
  result: unknown
): LinearCollectionResult<LinearIssue> {
  if (Array.isArray(result)) {
    return { items: result as LinearIssue[] }
  }
  if (!result || typeof result !== 'object') {
    return { items: [] }
  }
  const collection = result as Partial<LinearCollectionResult<LinearIssue>>
  if (!Array.isArray(collection.items)) {
    return { items: [] }
  }
  return {
    items: collection.items,
    ...(Array.isArray(collection.errors) ? { errors: collection.errors } : {}),
    ...(typeof collection.hasMore === 'boolean' ? { hasMore: collection.hasMore } : {})
  }
}

export async function linearStatus(
  settings: RuntimeLinearSettings
): Promise<LinearConnectionStatus> {
  return linearStatusForTarget(getLinearRuntimeTarget(settings))
}

export async function linearStatusForTarget(
  target: RuntimeClientTarget
): Promise<LinearConnectionStatus> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'linear.status', undefined, {
        timeoutMs: 15_000
      })
    : window.api.linear.status()
}

export async function linearTestConnection(
  settings: RuntimeLinearSettings,
  workspaceId?: string | null
): Promise<LinearConnectResult> {
  const target = getLinearRuntimeTarget(settings)
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'linear.testConnection', workspaceId ? { workspaceId } : undefined, {
        timeoutMs: 30_000
      })
    : window.api.linear.testConnection(workspaceId ? { workspaceId } : undefined)
}

export async function linearConnect(
  settings: RuntimeLinearSettings,
  apiKey: string
): Promise<LinearConnectResult> {
  const target = getLinearRuntimeTarget(settings)
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'linear.connect', { apiKey }, { timeoutMs: 30_000 })
    : window.api.linear.connect({ apiKey })
}

export async function linearDisconnect(settings: RuntimeLinearSettings): Promise<void> {
  return linearDisconnectWorkspace(settings)
}

export async function linearDisconnectWorkspace(
  settings: RuntimeLinearSettings,
  workspaceId?: string | null
): Promise<void> {
  const target = getLinearRuntimeTarget(settings)
  if (target.kind === 'environment') {
    await callRuntimeRpc(target, 'linear.disconnect', workspaceId ? { workspaceId } : undefined, {
      timeoutMs: 15_000
    })
    return
  }
  await window.api.linear.disconnect(workspaceId ? { workspaceId } : undefined)
}

export async function linearSelectWorkspace(
  settings: RuntimeLinearSettings,
  workspaceId: LinearWorkspaceSelection
): Promise<LinearConnectionStatus> {
  const target = getLinearRuntimeTarget(settings)
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'linear.selectWorkspace', { workspaceId }, { timeoutMs: 15_000 })
    : window.api.linear.selectWorkspace({ workspaceId })
}

export async function linearSearchIssues(
  settings: RuntimeLinearSettings,
  query: string,
  limit?: number,
  workspaceId?: LinearWorkspaceSelection | null,
  attributeFilter?: LinearIssueAttributeFilter | null
): Promise<LinearIssue[]> {
  return linearSearchIssuesForTarget(
    getLinearRuntimeTarget(settings),
    query,
    limit,
    workspaceId,
    attributeFilter
  )
}

export async function linearSearchIssuesForTarget(
  target: RuntimeClientTarget,
  query: string,
  limit?: number,
  workspaceId?: LinearWorkspaceSelection | null,
  attributeFilter?: LinearIssueAttributeFilter | null
): Promise<LinearIssue[]> {
  if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
    return []
  }
  const filter =
    attributeFilter && !isEmptyLinearIssueAttributeFilter(attributeFilter)
      ? canonicalizeLinearIssueAttributeFilter(attributeFilter)
      : undefined
  const payload = {
    query,
    limit,
    workspaceId: workspaceId ?? undefined,
    ...(filter ? { attributeFilter: filter } : {})
  }
  if (target.kind !== 'environment') {
    return window.api.linear.searchIssues(payload)
  }
  if (
    filter &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      LINEAR_SEARCH_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY,
      30_000
    ))
  ) {
    throw new LinearIssueAttributeFilterUnsupportedError()
  }
  return callRuntimeRpc(target, 'linear.searchIssues', payload, { timeoutMs: 30_000 })
}

export async function linearListIssues(
  settings: RuntimeLinearSettings,
  filter?: LinearIssueFilter,
  limit?: number,
  workspaceId?: LinearWorkspaceSelection | null,
  attributeFilter?: LinearIssueAttributeFilter | null
): Promise<LinearCollectionResult<LinearIssue>> {
  const target = getLinearRuntimeTarget(settings)
  const canonicalAttributeFilter =
    attributeFilter && !isEmptyLinearIssueAttributeFilter(attributeFilter)
      ? canonicalizeLinearIssueAttributeFilter(attributeFilter)
      : undefined
  const payload = {
    filter,
    limit,
    workspaceId: workspaceId ?? undefined,
    ...(canonicalAttributeFilter ? { attributeFilter: canonicalAttributeFilter } : {})
  }
  if (
    target.kind === 'environment' &&
    canonicalAttributeFilter &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      LINEAR_ISSUE_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY,
      30_000
    ))
  ) {
    // Old hosts strip unknown params; refuse here or unfiltered rows would display/cache as filtered.
    throw new LinearIssueAttributeFilterUnsupportedError()
  }
  const result =
    target.kind === 'environment'
      ? await callRuntimeRpc(target, 'linear.listIssues', payload, {
          timeoutMs: 30_000
        })
      : await window.api.linear.listIssues(payload)
  return normalizeLinearIssueCollectionResult(result)
}
