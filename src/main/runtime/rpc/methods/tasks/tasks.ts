import { errorMessage } from '#shared/errors/error-message'
import type { PluginJsonValue } from '#shared/plugins/workers/plugin-host-api-storage-schemas'
import { TasksListParams, TasksSourcesParams } from '#shared/rpc-contract/tasks/tasks-params'
import { normalizeVisibleTaskProviders } from '#shared/work-items/task-providers'
import {
  PLUGIN_TASK_SOURCE_LIST_METHOD,
  type PluginTaskListRequest
} from '#shared/work-items/unified-task-item'
import { PluginHostCallError } from '../../../../plugins/workers/host-api/plugin-host-call-scope'
import { defineMethod, notShared, type RpcContext } from '../../core'
import {
  ensurePluginRuntimeForRpc,
  getPluginServiceForRpc,
  listIdlePluginsForRpc
} from '../plugins/plugin-rpc-slots'
import {
  listUnifiedTasks,
  listUnifiedTaskSources,
  type TaskSourceAggregatorDeps
} from './task-source-aggregator'
import type { PluginTaskQueryOutcome, PluginTaskSourceEntry } from './task-source-queries'

function serializePluginTaskListRequest(request: PluginTaskListRequest): PluginJsonValue {
  return {
    sourceId: request.sourceId,
    sourceKey: request.sourceKey,
    ...(request.query !== undefined ? { query: request.query } : {}),
    state: request.state,
    limit: request.limit,
    projects: request.projects.map((project) => ({
      id: project.id,
      name: project.name,
      path: project.path,
      kind: project.kind,
      remoteUrl: project.remoteUrl,
      remoteCanonicalKey: project.remoteCanonicalKey,
      remoteHost: project.remoteHost
    }))
  }
}

async function listEnabledPluginTaskSources(): Promise<PluginTaskSourceEntry[]> {
  const idle = await listIdlePluginsForRpc()
  const entries =
    idle !== null ? idle : await (await import('../plugins/plugins')).listPluginsForRpc()
  const results: PluginTaskSourceEntry[] = []
  for (const entry of entries) {
    if (
      entry.status === 'disabled' ||
      entry.status === 'pending' ||
      entry.status === 'invalid' ||
      !entry.taskSources ||
      entry.taskSources.length === 0
    ) {
      continue
    }
    const hasWorkspaceRead = entry.capabilities.some((cap) => cap.kind === 'workspace:read')
    for (const source of entry.taskSources) {
      results.push({
        sourceKey: source.sourceKey,
        pluginKey: entry.pluginKey,
        pluginSourceId: source.id,
        title: source.title,
        repoHosts: source.repoHosts,
        fallback: source.fallback,
        hasWorker: entry.hasWorker,
        hasWorkspaceRead
      })
    }
  }
  return results
}

async function queryPluginTaskSourceViaBridge(
  plugin: PluginTaskSourceEntry,
  request: PluginTaskListRequest,
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<PluginTaskQueryOutcome> {
  try {
    await ensurePluginRuntimeForRpc()
  } catch (error) {
    return {
      status: 'error',
      message: errorMessage(error)
    }
  }
  const service = getPluginServiceForRpc()
  if (!service) {
    return { status: 'error', message: 'Plugin service is not available on this host.' }
  }
  if (!service.options.isPluginSystemEnabled()) {
    return { status: 'unsupported', message: 'Plugin system is disabled on this host.' }
  }
  const approved = service.findApprovedPlugin(plugin.pluginKey)
  if (!approved) {
    return {
      status: 'error',
      message: `Plugin "${plugin.pluginKey}" is not enabled or approved.`
    }
  }
  if (!approved.manifest.main) {
    return {
      status: 'unsupported',
      message: `Plugin "${plugin.pluginKey}" has no worker entry; register orca.panels.handle('${PLUGIN_TASK_SOURCE_LIST_METHOD}', ...) to support orca tasks list.`
    }
  }
  const hasWorkspaceRead = approved.manifest.capabilities.some(
    (cap) => cap.kind === 'workspace:read'
  )
  const scopedRequest: PluginTaskListRequest = hasWorkspaceRead
    ? request
    : { ...request, projects: [] }
  try {
    const data = await service.panelBridge.request({
      pluginKey: plugin.pluginKey,
      caller: {
        id: 'orca-tasks-cli',
        surface: 'panel',
        contributionId: plugin.pluginSourceId
      },
      name: PLUGIN_TASK_SOURCE_LIST_METHOD,
      input: serializePluginTaskListRequest(scopedRequest),
      timeoutMs: options.timeoutMs,
      signal: options.signal
    })
    return { status: 'ok', data }
  } catch (error) {
    if (error instanceof PluginHostCallError && error.code === 'unknown_method') {
      return {
        status: 'unsupported',
        message: `Plugin "${plugin.pluginKey}" does not handle '${PLUGIN_TASK_SOURCE_LIST_METHOD}'. Register orca.panels.handle('${PLUGIN_TASK_SOURCE_LIST_METHOD}', ...) in its worker.`
      }
    }
    return {
      status: 'error',
      message: errorMessage(error)
    }
  }
}

function createAggregatorDeps(context: RpcContext): TaskSourceAggregatorDeps {
  const { runtime } = context
  return {
    listRepos: () => {
      runtime.parts.projects.enrichMissingRepoGitRemoteIdentities()
      return runtime.parts.catalog.listVisibleRepos()
    },
    listWorktreeHints: async () => {
      const result = await runtime.parts.catalog.listManagedWorktrees(
        undefined,
        Number.MAX_SAFE_INTEGER,
        false
      )
      return result.worktrees.map((wt) => ({
        repoId: wt.repoId,
        path: wt.path,
        hostId: wt.hostId
      }))
    },
    getVisibleTaskProviders: () => {
      const settings = runtime.parts.host.getClientSettings()
      return normalizeVisibleTaskProviders(settings.visibleTaskProviders)
    },
    listPluginTaskSources: () => listEnabledPluginTaskSources(),
    listGitHubRepoWorkItems: (repoId, limit, query) =>
      runtime.listRepoWorkItems(repoId, limit, query, undefined, undefined, { sort: 'updated' }),
    listGitLabRepoWorkItems: (repoId, state, perPage, query) =>
      runtime.listGitLabRepoWorkItems(repoId, state, 1, perPage, query),
    isLinearConnected: async () => (await runtime.linearStatus()).connected,
    listLinearIssues: (filter, limit) => runtime.linearListIssues(filter, limit),
    searchLinearIssues: (query, limit) => runtime.linearSearchIssues(query, limit),
    isJiraConnected: async () => (await runtime.jiraStatus()).connected,
    listJiraIssues: (filter, limit) => runtime.jiraListIssues(filter, limit),
    searchJiraIssues: (jql, limit) =>
      runtime.jiraSearchIssues(jql, limit, undefined, context.signal),
    queryPluginTaskSource: queryPluginTaskSourceViaBridge
  }
}

export const TASKS_METHODS = [
  defineMethod({
    name: 'tasks.sources',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: TasksSourcesParams,
    handler: async (params, context) =>
      listUnifiedTaskSources(createAggregatorDeps(context), {
        repo: params?.repo,
        cwd: params?.cwd,
        hostId: params?.hostId
      })
  }),
  defineMethod({
    name: 'tasks.list',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: TasksListParams,
    handler: async (params, context) =>
      listUnifiedTasks(createAggregatorDeps(context), {
        source: params?.source,
        repo: params?.repo,
        cwd: params?.cwd,
        hostId: params?.hostId,
        query: params?.query,
        state: params?.state,
        limit: params?.limit,
        allSources: params?.allSources,
        timeoutMs: params?.timeoutMs,
        signal: context.signal
      })
  })
]
