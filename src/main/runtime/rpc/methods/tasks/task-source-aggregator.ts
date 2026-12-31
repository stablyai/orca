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
import { errorMessage, mergeTaskSourceQueryResult } from './task-source-query-filters'
import { InvalidArgumentError } from '../../core'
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
const PLUGIN_DISCOVERY_ERROR_SOURCE_ID: TaskSourceId = 'plugin:runtime/discovery'
const PLUGIN_FALLBACK_TIMEOUT_SOURCE_ID: TaskSourceId = 'plugin:runtime/fallback'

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

async function discoverPluginTaskSourcesSafe(
  listPluginTaskSources: () => Promise<PluginTaskSourceEntry[]>
): Promise<{ plugins: PluginTaskSourceEntry[]; discoveryError?: string }> {
  try {
    return { plugins: await listPluginTaskSources() }
  } catch (error) {
    return { plugins: [], discoveryError: errorMessage(error) }
  }
}

export async function listUnifiedTaskSources(
  deps: TaskSourceAggregatorDeps,
  request: ListUnifiedTaskSourcesRequest = {}
): Promise<ListUnifiedTaskSourcesResult> {
  const visibleProviders = deps.getVisibleTaskProviders()
  const visibleSet = new Set<TaskProvider>(visibleProviders)
  const { plugins, discoveryError } = await discoverPluginTaskSourcesSafe(
    deps.listPluginTaskSources
  )
  const pluginsByKey = new Map<TaskSourceId, PluginTaskSourceEntry>(
    plugins.map((entry) => [entry.sourceKey, entry] as const)
  )
  const { repos, scopedRepo } = await resolveScopedRepos(deps.listRepos(), deps.listWorktreeHints, {
    repo: request.repo,
    cwd: request.cwd,
    hostId: request.hostId
  })
  const fullRegistry = buildRegistry(TASK_PROVIDERS, plugins)
  // Match listUnifiedTasks ownership: UI-only plugins and hidden built-ins do not claim repos in auto routing.
  const activeRegistry = buildRegistry(
    visibleProviders,
    plugins.filter((plugin) => plugin.hasWorker)
  )
  const sources: UnifiedTaskSourceDescriptor[] = fullRegistry.handlers.map((handler) => {
    const matchedRepoIds = activeRegistry.get(handler.id)
      ? activeRegistry
          .selectReposForSource(handler.id, repos, { mode: 'auto' })
          .consumedRepos.map((repo) => repo.id)
      : []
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
        matchedRepoIds,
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
      matchedRepoIds
    }
  })

  if (discoveryError) {
    sources.push({
      sourceId: PLUGIN_DISCOVERY_ERROR_SOURCE_ID,
      label: 'Plugins',
      kind: 'plugin',
      scope: 'repo',
      visible: true,
      supportsList: false,
      matchedRepoIds: [],
      note: `Plugin task source discovery failed: ${discoveryError}`
    })
  }

  return {
    sources,
    ...(scopedRepo ? { scopedRepoId: scopedRepo.id, scopedRepoName: scopedRepo.displayName } : {})
  }
}

function selectUnifiedTaskHandlers(params: {
  request: ListUnifiedTasksRequest
  repos: readonly Repo[]
  scopedRepo: Repo | undefined
  activeRegistry: TaskSourceHandlerRegistry
  allRegistry: TaskSourceHandlerRegistry
  pluginsByKey: ReadonlyMap<TaskSourceId, PluginTaskSourceEntry>
  discoveryError?: string
}): { selectedHandlers: TaskSourceHandler[]; routingRegistry: TaskSourceHandlerRegistry } {
  const { request, repos, scopedRepo, activeRegistry, allRegistry, pluginsByKey, discoveryError } =
    params
  if (request.source) {
    try {
      return {
        selectedHandlers: [
          resolveRequestedSourceHandler(request.source, allRegistry.handlers, pluginsByKey)
        ],
        routingRegistry: allRegistry
      }
    } catch (error) {
      if (discoveryError && error instanceof InvalidArgumentError) {
        throw new InvalidArgumentError(
          `${error.message} Plugin task source discovery also failed: ${discoveryError}`
        )
      }
      throw error
    }
  }
  return {
    routingRegistry: activeRegistry,
    selectedHandlers: activeRegistry.handlers.filter((handler) => {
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
}

async function runUnsupportedPluginFallbacks(params: {
  initialPairs: readonly { handler: TaskSourceHandler; targetRepos: readonly Repo[] }[]
  results: SingleSourceQueryResult[]
  visibleProviders: readonly TaskProvider[]
  queryablePlugins: readonly PluginTaskSourceEntry[]
  queriedRepoIdsBySource: Map<TaskSourceId, Set<string>>
  remainingTimeoutMs: () => number
  runHandler: (
    handler: TaskSourceHandler,
    targetRepos: readonly Repo[]
  ) => Promise<SingleSourceQueryResult>
}): Promise<void> {
  const {
    initialPairs,
    results,
    visibleProviders,
    queryablePlugins,
    queriedRepoIdsBySource,
    remainingTimeoutMs,
    runHandler
  } = params
  const unsupportedPluginIds = new Set<TaskSourceId>()
  let pendingOrphans = new Map<string, Repo>()
  for (let i = 0; i < initialPairs.length; i++) {
    const { handler, targetRepos } = initialPairs[i]
    if (handler.kind === 'plugin' && results[i].report.status === 'unsupported') {
      unsupportedPluginIds.add(handler.id)
      for (const repo of targetRepos) {
        pendingOrphans.set(repo.id, repo)
      }
    }
  }

  while (pendingOrphans.size > 0 && remainingTimeoutMs() > 0) {
    const orphanedRepos = [...pendingOrphans.values()]
    const fallbackRegistry = buildRegistry(
      visibleProviders,
      queryablePlugins.filter((plugin) => !unsupportedPluginIds.has(plugin.sourceKey))
    )
    const roundPairs = fallbackRegistry.handlers
      .filter((handler) => handler.scope === 'repo')
      .flatMap((handler) => {
        const alreadyQueried = queriedRepoIdsBySource.get(handler.id)
        const retryRepos = fallbackRegistry
          .selectReposForSource(handler.id, orphanedRepos, { mode: 'auto' })
          .consumedRepos.filter((repo) => !alreadyQueried?.has(repo.id))
        return retryRepos.length > 0 ? [{ handler, retryRepos }] : []
      })
    if (roundPairs.length === 0) {
      break
    }
    for (const { handler, retryRepos } of roundPairs) {
      const seen = queriedRepoIdsBySource.get(handler.id) ?? new Set<string>()
      for (const repo of retryRepos) {
        seen.add(repo.id)
      }
      queriedRepoIdsBySource.set(handler.id, seen)
    }
    const fallbackResults = await Promise.all(
      roundPairs.map(async ({ handler, retryRepos }) => ({
        handler,
        retryRepos,
        result: await runHandler(handler, retryRepos)
      }))
    )
    const nextOrphans = new Map<string, Repo>()
    for (const { handler, retryRepos, result } of fallbackResults) {
      mergeTaskSourceQueryResult(results, result)
      if (handler.kind === 'plugin' && result.report.status === 'unsupported') {
        unsupportedPluginIds.add(handler.id)
        for (const repo of retryRepos) {
          nextOrphans.set(repo.id, repo)
        }
      }
    }
    pendingOrphans = nextOrphans
  }

  if (pendingOrphans.size > 0 && remainingTimeoutMs() <= 0) {
    const skipped = [...pendingOrphans.values()]
    const skippedNames = skipped.map((repo) => repo.displayName).join(', ')
    results.push({
      items: [],
      report: {
        sourceId: PLUGIN_FALLBACK_TIMEOUT_SOURCE_ID,
        label: 'Fallback',
        kind: 'plugin',
        scope: 'repo',
        status: 'error',
        itemCount: 0,
        repoIds: skipped.map((repo) => repo.id),
        message: `Fallback query skipped after deadline expired for: ${skippedNames}.`
      }
    })
  }
}

export async function listUnifiedTasks(
  deps: TaskSourceAggregatorDeps,
  request: ListUnifiedTasksRequest = {}
): Promise<UnifiedTaskListResult> {
  const visibleProviders = deps.getVisibleTaskProviders()
  const { plugins, discoveryError } = await discoverPluginTaskSourcesSafe(
    deps.listPluginTaskSources
  )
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
  const { selectedHandlers, routingRegistry } = selectUnifiedTaskHandlers({
    request,
    repos,
    scopedRepo,
    activeRegistry,
    allRegistry,
    pluginsByKey,
    discoveryError
  })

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

  if (!request.source && discoveryError) {
    results.push({
      items: [],
      report: {
        sourceId: PLUGIN_DISCOVERY_ERROR_SOURCE_ID,
        label: 'Plugins',
        kind: 'plugin',
        scope: 'repo',
        status: 'error',
        itemCount: 0,
        repoIds: [],
        message: `Plugin task source discovery failed: ${discoveryError}`
      }
    })
  }

  // If auto-routed plugin workers do not implement tasks.list, keep retrying orphaned repos on remaining handlers.
  if (!request.source) {
    await runUnsupportedPluginFallbacks({
      initialPairs,
      results,
      visibleProviders,
      queryablePlugins,
      queriedRepoIdsBySource,
      remainingTimeoutMs,
      runHandler
    })
  }

  return {
    items: sortUnifiedTaskItems(results.flatMap((result) => result.items)).slice(0, limit),
    sources: results.map((result) => result.report)
  }
}
