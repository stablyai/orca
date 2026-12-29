import type { Repo } from '#shared/repository/repo-types'
import {
  BUILTIN_TASK_SOURCE_HANDLERS,
  createTaskSourceHandlerRegistry,
  type TaskSourceHandler,
  type TaskSourceHandlerRegistry
} from '#shared/work-items/task-source-handlers'
import {
  TASK_PROVIDERS,
  type TaskProvider,
  type TaskSourceId
} from '#shared/work-items/task-providers'
import {
  PLUGIN_TASK_SOURCE_LIST_METHOD,
  sortUnifiedTaskItems,
  type UnifiedTaskListResult,
  type UnifiedTaskSourceDescriptor,
  type UnifiedTaskSourceReport,
  type UnifiedTaskStateFilter
} from '#shared/work-items/unified-task-item'
import {
  queryGitHubSource,
  queryGitLabSource,
  queryJiraSource,
  queryLinearSource,
  queryPluginSource,
  type PluginTaskSourceEntry,
  type SingleSourceQueryResult,
  type TaskSourceQueryDeps
} from './task-source-queries'
import { mergeTaskSourceQueryResult } from './task-source-query-filters'
import {
  resolveRequestedSourceHandler,
  resolveScopedRepos,
  type TaskSourceWorktreeHint
} from './task-source-repo-scope'

export type { TaskSourceWorktreeHint } from './task-source-repo-scope'

export type TaskSourceAggregatorDeps = TaskSourceQueryDeps & {
  listRepos: () => Repo[]
  listWorktreeHints: () => Promise<TaskSourceWorktreeHint[]>
  getVisibleTaskProviders: () => TaskProvider[]
  listPluginTaskSources: () => Promise<PluginTaskSourceEntry[]>
}

export type ListUnifiedTaskSourcesRequest = {
  repo?: string
  cwd?: string
  hostId?: string
}

export type ListUnifiedTaskSourcesResult = {
  sources: UnifiedTaskSourceDescriptor[]
  scopedRepoId?: string
  scopedRepoName?: string
}

export type ListUnifiedTasksRequest = {
  source?: string
  repo?: string
  cwd?: string
  hostId?: string
  query?: string
  state?: UnifiedTaskStateFilter
  limit?: number
  allSources?: boolean
  timeoutMs?: number
  signal?: AbortSignal
}

const DEFAULT_TASK_LIST_LIMIT = 50
const DEFAULT_PLUGIN_TIMEOUT_MS = 15_000

function buildRegistry(
  visibleTaskProviders: readonly TaskProvider[],
  plugins: readonly PluginTaskSourceEntry[]
): TaskSourceHandlerRegistry {
  return createTaskSourceHandlerRegistry({
    visibleTaskProviders,
    pluginTaskSources: plugins.map((plugin) => ({
      sourceKey: plugin.sourceKey,
      title: plugin.title,
      repoHosts: plugin.repoHosts,
      fallback: plugin.fallback
    }))
  })
}

export async function listUnifiedTaskSources(
  deps: TaskSourceAggregatorDeps,
  request: ListUnifiedTaskSourcesRequest = {}
): Promise<ListUnifiedTaskSourcesResult> {
  const visibleSet = new Set<TaskProvider>(deps.getVisibleTaskProviders())
  const plugins = await deps.listPluginTaskSources()
  const pluginsByKey = new Map<TaskSourceId, PluginTaskSourceEntry>(
    plugins.map((entry) => [entry.sourceKey, entry] as const)
  )
  const { repos, scopedRepo } = await resolveScopedRepos(deps.listRepos(), deps.listWorktreeHints, {
    repo: request.repo,
    cwd: request.cwd,
    hostId: request.hostId
  })
  const fullRegistry = buildRegistry(TASK_PROVIDERS, plugins)
  const sources: UnifiedTaskSourceDescriptor[] = fullRegistry.handlers.map((handler) => {
    const selection = fullRegistry.selectReposForSource(handler.id, repos, { mode: 'auto' })
    const plugin = pluginsByKey.get(handler.id)
    if (plugin) {
      return {
        sourceId: handler.id,
        label: handler.label,
        kind: 'plugin',
        scope: handler.scope,
        visible: true,
        supportsList: plugin.hasWorker,
        ...(plugin.repoHosts && plugin.repoHosts.length > 0 ? { repoHosts: plugin.repoHosts } : {}),
        ...(plugin.fallback ? { fallback: true } : {}),
        matchedRepoIds: selection.consumedRepos.map((repo) => repo.id),
        pluginKey: plugin.pluginKey,
        pluginSourceId: plugin.pluginSourceId,
        ...(!plugin.hasWorker
          ? {
              note: `UI-only plugin; add a worker handling '${PLUGIN_TASK_SOURCE_LIST_METHOD}' for CLI reads.`
            }
          : {})
      }
    }
    const builtinProvider = TASK_PROVIDERS.find((provider) => provider === handler.id)
    return {
      sourceId: handler.id,
      label: handler.label,
      kind: 'builtin',
      scope: handler.scope,
      visible: builtinProvider ? visibleSet.has(builtinProvider) : true,
      supportsList: true,
      matchedRepoIds: selection.consumedRepos.map((repo) => repo.id)
    }
  })

  return {
    sources,
    ...(scopedRepo ? { scopedRepoId: scopedRepo.id, scopedRepoName: scopedRepo.displayName } : {})
  }
}

export async function listUnifiedTasks(
  deps: TaskSourceAggregatorDeps,
  request: ListUnifiedTasksRequest = {}
): Promise<UnifiedTaskListResult> {
  const visibleProviders = deps.getVisibleTaskProviders()
  const plugins = await deps.listPluginTaskSources()
  const pluginsByKey = new Map<TaskSourceId, PluginTaskSourceEntry>(
    plugins.map((entry) => [entry.sourceKey, entry] as const)
  )
  const state: UnifiedTaskStateFilter = request.state ?? 'open'
  const limit = request.limit ?? DEFAULT_TASK_LIST_LIMIT
  const timeoutMs = request.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS
  const { repos, scopedRepo } = await resolveScopedRepos(deps.listRepos(), deps.listWorktreeHints, {
    repo: request.repo,
    cwd: request.cwd,
    hostId: request.hostId,
    allSources: request.allSources
  })

  const queryablePlugins = plugins.filter((plugin) => plugin.hasWorker)
  const activeRegistry = buildRegistry(visibleProviders, queryablePlugins)
  const allRegistry = buildRegistry(TASK_PROVIDERS, plugins)

  let selectedHandlers: TaskSourceHandler[]
  let routingRegistry: TaskSourceHandlerRegistry
  if (request.source) {
    selectedHandlers = [
      resolveRequestedSourceHandler(request.source, allRegistry.handlers, pluginsByKey)
    ]
    routingRegistry = allRegistry
  } else {
    routingRegistry = activeRegistry
    selectedHandlers = activeRegistry.handlers.filter((handler) => {
      if (scopedRepo && !request.allSources) {
        if (handler.scope === 'account') {
          return false
        }
        return (
          activeRegistry.selectReposForSource(handler.id, repos, { mode: 'auto' }).consumedRepos
            .length > 0
        )
      }
      return true
    })
  }

  const deadlineMs = Date.now() + timeoutMs
  const remainingTimeoutMs = (): number => Math.max(0, deadlineMs - Date.now())

  const runHandler = async (
    handler: TaskSourceHandler,
    targetRepos: readonly Repo[]
  ): Promise<SingleSourceQueryResult> => {
    if (handler.id === BUILTIN_TASK_SOURCE_HANDLERS.github.id) {
      return queryGitHubSource(deps, targetRepos, { query: request.query, state, limit })
    }
    if (handler.id === BUILTIN_TASK_SOURCE_HANDLERS.gitlab.id) {
      return queryGitLabSource(deps, targetRepos, { query: request.query, state, limit })
    }
    if (handler.id === BUILTIN_TASK_SOURCE_HANDLERS.linear.id) {
      return queryLinearSource(deps, { query: request.query, state, limit })
    }
    if (handler.id === BUILTIN_TASK_SOURCE_HANDLERS.jira.id) {
      return queryJiraSource(deps, { query: request.query, state, limit })
    }
    const plugin = pluginsByKey.get(handler.id)
    if (!plugin) {
      const emptyReport: UnifiedTaskSourceReport = {
        sourceId: handler.id,
        label: handler.label,
        kind: 'plugin',
        scope: handler.scope,
        status: 'error',
        itemCount: 0,
        repoIds: [],
        message: 'Plugin task source is no longer available.'
      }
      return { items: [], report: emptyReport }
    }
    return queryPluginSource(deps.queryPluginTaskSource, plugin, handler, targetRepos, {
      query: request.query,
      state,
      limit,
      timeoutMs: remainingTimeoutMs(),
      signal: request.signal,
      skipWhenEmptyRepoScope: !request.source
    })
  }

  const initialPairs = selectedHandlers.map((handler) => ({
    handler,
    targetRepos:
      request.source && (handler.kind === 'builtin' || request.repo)
        ? repos
        : routingRegistry.selectReposForSource(handler.id, repos, {
            mode: request.source ? 'manual' : 'auto'
          }).consumedRepos
  }))
  const queriedRepoIdsBySource = new Map<TaskSourceId, Set<string>>()
  for (const { handler, targetRepos } of initialPairs) {
    queriedRepoIdsBySource.set(handler.id, new Set(targetRepos.map((repo) => repo.id)))
  }
  const results: SingleSourceQueryResult[] = await Promise.all(
    initialPairs.map(({ handler, targetRepos }) => runHandler(handler, targetRepos))
  )

  // Surface UI-only plugins as unsupported in unscoped/all-sources listings without letting them claim repos.
  if (!request.source && (!scopedRepo || request.allSources)) {
    for (const plugin of plugins) {
      if (plugin.hasWorker) {
        continue
      }
      const handler = allRegistry.get(plugin.sourceKey)
      if (handler) {
        results.push(
          await queryPluginSource(deps.queryPluginTaskSource, plugin, handler, [], {
            query: request.query,
            state,
            limit,
            timeoutMs: remainingTimeoutMs(),
            signal: request.signal
          })
        )
      }
    }
  }

  // If an auto-routed plugin worker does not implement tasks.list, retry its repos on remaining fallback handlers.
  if (!request.source && remainingTimeoutMs() > 0) {
    const unsupportedPluginIds = new Set<TaskSourceId>()
    const orphanedById = new Map<string, Repo>()
    for (let i = 0; i < initialPairs.length; i++) {
      const { handler, targetRepos } = initialPairs[i]
      if (handler.kind === 'plugin' && results[i].report.status === 'unsupported') {
        unsupportedPluginIds.add(handler.id)
        for (const repo of targetRepos) {
          orphanedById.set(repo.id, repo)
        }
      }
    }
    if (unsupportedPluginIds.size > 0 && orphanedById.size > 0) {
      const orphanedRepos = [...orphanedById.values()]
      const fallbackRegistry = buildRegistry(
        visibleProviders,
        queryablePlugins.filter((plugin) => !unsupportedPluginIds.has(plugin.sourceKey))
      )
      const fallbackResults = await Promise.all(
        fallbackRegistry.handlers
          .filter((handler) => handler.scope === 'repo')
          .map(async (handler) => {
            const alreadyQueried = queriedRepoIdsBySource.get(handler.id)
            const retryRepos = fallbackRegistry
              .selectReposForSource(handler.id, orphanedRepos, { mode: 'auto' })
              .consumedRepos.filter((repo) => !alreadyQueried?.has(repo.id))
            if (retryRepos.length === 0) {
              return null
            }
            return { handler, result: await runHandler(handler, retryRepos) }
          })
      )
      for (const entry of fallbackResults) {
        if (entry) {
          mergeTaskSourceQueryResult(results, entry.result)
        }
      }
    }
  }

  return {
    items: sortUnifiedTaskItems(results.flatMap((result) => result.items)).slice(0, limit),
    sources: results.map((result) => result.report)
  }
}
