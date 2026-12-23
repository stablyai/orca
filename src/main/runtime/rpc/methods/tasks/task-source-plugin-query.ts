import type { Repo } from '../../../../../shared/repository/repo-types'
import type { PluginTaskSourceId } from '../../../../../shared/work-items/task-providers'
import {
  extractTaskSourceRemoteInfo,
  type TaskSourceHandler
} from '../../../../../shared/work-items/task-source-handlers'
import {
  isValidPluginTaskListPayload,
  normalizePluginTaskItems,
  PLUGIN_TASK_SOURCE_LIST_METHOD,
  type PluginTaskListProjectInput,
  type PluginTaskListRequest,
  type UnifiedTaskItem,
  type UnifiedTaskSourceReport,
  type UnifiedTaskStateFilter
} from '../../../../../shared/work-items/unified-task-item'

export type PluginTaskSourceEntry = {
  sourceKey: PluginTaskSourceId
  pluginKey: string
  pluginSourceId: string
  title: string
  repoHosts?: string[]
  fallback?: true
  hasWorker: boolean
  hasWorkspaceRead?: boolean
}

export type PluginTaskQueryOutcome =
  | { status: 'ok'; data: unknown }
  | { status: 'unsupported'; message: string }
  | { status: 'error'; message: string }

export type SingleSourceQueryResult = {
  items: UnifiedTaskItem[]
  report: UnifiedTaskSourceReport
}

export type PluginTaskQueryFn = (
  plugin: PluginTaskSourceEntry,
  request: PluginTaskListRequest,
  options: { timeoutMs: number; signal?: AbortSignal }
) => Promise<PluginTaskQueryOutcome>

function toPluginProjectInput(repo: Repo): PluginTaskListProjectInput {
  const remote = extractTaskSourceRemoteInfo(repo)
  return {
    id: repo.id,
    name: repo.displayName,
    path: repo.path,
    kind: repo.kind === 'folder' ? 'folder' : 'git',
    remoteUrl: remote.remoteUrl,
    remoteCanonicalKey: remote.canonicalKey,
    remoteHost: remote.bareHost
  }
}

export async function queryPluginSource(
  queryPluginTaskSource: PluginTaskQueryFn,
  plugin: PluginTaskSourceEntry,
  handler: TaskSourceHandler,
  repos: readonly Repo[],
  options: {
    query?: string
    state: UnifiedTaskStateFilter
    limit: number
    timeoutMs: number
    signal?: AbortSignal
    skipWhenEmptyRepoScope?: boolean
  }
): Promise<SingleSourceQueryResult> {
  const repoIds = repos.map((repo) => repo.id)
  if (!plugin.hasWorker) {
    return {
      items: [],
      report: {
        sourceId: plugin.sourceKey,
        label: plugin.title,
        kind: 'plugin',
        scope: handler.scope,
        status: 'unsupported',
        itemCount: 0,
        repoIds,
        pluginKey: plugin.pluginKey,
        pluginSourceId: plugin.pluginSourceId,
        message: `Plugin has no worker entry; register orca.panels.handle('${PLUGIN_TASK_SOURCE_LIST_METHOD}', ...) to support orca tasks list.`
      }
    }
  }
  if (options.skipWhenEmptyRepoScope && handler.scope === 'repo' && repos.length === 0) {
    return {
      items: [],
      report: {
        sourceId: plugin.sourceKey,
        label: plugin.title,
        kind: 'plugin',
        scope: handler.scope,
        status: 'skipped',
        itemCount: 0,
        repoIds,
        pluginKey: plugin.pluginKey,
        pluginSourceId: plugin.pluginSourceId,
        message: 'No matching repositories.'
      }
    }
  }
  if (options.timeoutMs <= 0) {
    return {
      items: [],
      report: {
        sourceId: plugin.sourceKey,
        label: plugin.title,
        kind: 'plugin',
        scope: handler.scope,
        status: 'error',
        itemCount: 0,
        repoIds,
        pluginKey: plugin.pluginKey,
        pluginSourceId: plugin.pluginSourceId,
        message: `Timed out waiting for earlier task sources before querying "${plugin.pluginKey}".`
      }
    }
  }
  const projects =
    plugin.hasWorkspaceRead === true ? repos.map((repo) => toPluginProjectInput(repo)) : []
  const request: PluginTaskListRequest = {
    sourceId: plugin.pluginSourceId,
    sourceKey: plugin.sourceKey,
    ...(options.query ? { query: options.query } : {}),
    state: options.state,
    limit: options.limit,
    projects
  }
  const outcome = await queryPluginTaskSource(plugin, request, {
    timeoutMs: options.timeoutMs,
    signal: options.signal
  })
  if (outcome.status !== 'ok') {
    return {
      items: [],
      report: {
        sourceId: plugin.sourceKey,
        label: plugin.title,
        kind: 'plugin',
        scope: handler.scope,
        status: outcome.status,
        itemCount: 0,
        repoIds,
        pluginKey: plugin.pluginKey,
        pluginSourceId: plugin.pluginSourceId,
        message: outcome.message
      }
    }
  }
  if (!isValidPluginTaskListPayload(outcome.data)) {
    return {
      items: [],
      report: {
        sourceId: plugin.sourceKey,
        label: plugin.title,
        kind: 'plugin',
        scope: handler.scope,
        status: 'error',
        itemCount: 0,
        repoIds,
        pluginKey: plugin.pluginKey,
        pluginSourceId: plugin.pluginSourceId,
        message: `Plugin "${plugin.pluginKey}" returned an invalid '${PLUGIN_TASK_SOURCE_LIST_METHOD}' payload; expected an array or { items: [...] }.`
      }
    }
  }
  const rawCount = Array.isArray(outcome.data)
    ? outcome.data.length
    : typeof outcome.data === 'object' &&
        outcome.data !== null &&
        'items' in outcome.data &&
        Array.isArray(outcome.data.items)
      ? outcome.data.items.length
      : 0
  const reposById = new Map(
    repos.map((repo) => [repo.id, { id: repo.id, displayName: repo.displayName }] as const)
  )
  const items = normalizePluginTaskItems(outcome.data, {
    sourceId: plugin.sourceKey,
    sourceLabel: plugin.title,
    pluginKey: plugin.pluginKey,
    pluginSourceId: plugin.pluginSourceId,
    reposById
  })
  if (rawCount > 0 && items.length === 0) {
    return {
      items: [],
      report: {
        sourceId: plugin.sourceKey,
        label: plugin.title,
        kind: 'plugin',
        scope: handler.scope,
        status: 'error',
        itemCount: 0,
        repoIds,
        pluginKey: plugin.pluginKey,
        pluginSourceId: plugin.pluginSourceId,
        message: `Plugin "${plugin.pluginKey}" returned ${rawCount} row(s) from '${PLUGIN_TASK_SOURCE_LIST_METHOD}', none of which were valid task items.`
      }
    }
  }
  return {
    items,
    report: {
      sourceId: plugin.sourceKey,
      label: plugin.title,
      kind: 'plugin',
      scope: handler.scope,
      status: 'ok',
      itemCount: items.length,
      repoIds,
      pluginKey: plugin.pluginKey,
      pluginSourceId: plugin.pluginSourceId
    }
  }
}
