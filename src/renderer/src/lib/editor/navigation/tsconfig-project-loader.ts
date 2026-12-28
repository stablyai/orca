import { createTimedLruCache } from './definition-candidate-ranking'
import { joinWorktreePath } from './import-candidate-paths'
import {
  clearTsconfigAncestorCaches,
  loadOwningAncestorConfig,
  type LoadedTsconfigGraph,
  type TsconfigPathsProbe
} from './tsconfig-ancestor-discovery'
import {
  createLoadBudget,
  dirnameRel,
  mergeUniqueByPath,
  setBoundedGeneration,
  type LoadBudget
} from './tsconfig-config-dir'
import {
  MAX_READ_CONCURRENCY,
  resolveProjectWithExtends,
  type GraphCtx,
  type TsconfigReadFile
} from './tsconfig-extends-loader'
import {
  EMPTY_CONFIG,
  MAX_TSCONFIG_BYTES,
  mergeTsconfigConfigs,
  type TsconfigPathsConfig
} from './tsconfig-paths-resolver'
import type { TsconfigProject } from './tsconfig-project-ownership'
import { isCaseInsensitiveRuntimeRoot } from '../../../../../shared/file-access/cross-platform-path'

export type { TsconfigPathsProbe, TsconfigReadFile }

export type LoadWorktreeTsconfigOptions = {
  importerRelativePath?: string
  pathsExist?: (filePaths: string[]) => Promise<boolean[]>
  probePathsExist?: TsconfigPathsProbe
  signal?: AbortSignal
  passive?: boolean
}

const CACHE_MAX_WORKTREES = 32
const CACHE_TTL_MS = 30_000
const MAX_PROJECTS = 32
const MAX_REFERENCE_DEPTH = 3
const MAX_CONFIG_READS_ACTIVE = 48
const MAX_CONFIG_READS_PASSIVE = 16

const configCache = createTimedLruCache<TsconfigPathsConfig>(CACHE_MAX_WORKTREES, CACHE_TTL_MS)
const configCacheGenerations = new Map<string, number>()
const inFlightLoads = new Map<string, Promise<TsconfigPathsConfig>>()
let nextLoadGeneration = 0

export function clearTsconfigPathsCache(): void {
  configCache.clear()
  configCacheGenerations.clear()
  inFlightLoads.clear()
  clearTsconfigAncestorCaches()
}

const makeBudget = (options?: LoadWorktreeTsconfigOptions): LoadBudget =>
  createLoadBudget(
    options?.passive ? MAX_CONFIG_READS_PASSIVE : MAX_CONFIG_READS_ACTIVE,
    options?.signal
  )

async function loadTsconfigGraphFromEntry(
  ctx: GraphCtx,
  entryPath: string,
  rawText?: string
): Promise<LoadedTsconfigGraph> {
  const { budget } = ctx
  const projects: TsconfigProject[] = []
  const visitedRefs = new Set<string>([entryPath])
  let frontier: { configPath: string; initialText?: string }[] = [
    { configPath: entryPath, initialText: rawText }
  ]
  let truncated = false
  let discoveryTruncated = false
  for (let depth = 0; depth <= MAX_REFERENCE_DEPTH && frontier.length > 0; depth += 1) {
    const nextFrontier: { configPath: string }[] = []
    let offset = 0
    while (offset < frontier.length && projects.length < MAX_PROJECTS) {
      if (
        budget.signal?.aborted ||
        (budget.readsRemaining <= 0 && frontier[offset].initialText === undefined)
      ) {
        budget.hadReadError = true
        frontier = []
        break
      }
      const batch = frontier.slice(
        offset,
        offset + Math.min(MAX_READ_CONCURRENCY, MAX_PROJECTS - projects.length)
      )
      offset += batch.length
      const level = await Promise.all(
        batch.map((item) =>
          resolveProjectWithExtends(
            ctx,
            item.configPath,
            dirnameRel(item.configPath),
            0,
            new Set(),
            item.initialText
          )
        )
      )
      for (let i = 0; i < level.length; i += 1) {
        const loaded = level[i]
        if (!loaded) {
          if (batch[i].initialText === undefined) {
            budget.hadReadError = true
          }
          continue
        }
        truncated ||= loaded.truncated
        discoveryTruncated ||= loaded.discoveryTruncated
        projects.push(loaded.project)
        for (const refPath of loaded.referencePaths.filter((ref) => !visitedRefs.has(ref))) {
          if (depth < MAX_REFERENCE_DEPTH) {
            visitedRefs.add(refPath)
            nextFrontier.push({ configPath: refPath })
          } else {
            truncated = true
            discoveryTruncated = true
          }
        }
      }
    }
    if (frontier.length === 0) {
      break
    }
    const refOverflow =
      offset < frontier.length || (projects.length >= MAX_PROJECTS && nextFrontier.length > 0)
    truncated ||= refOverflow
    discoveryTruncated ||= refOverflow
    frontier = nextFrontier
  }
  const discoveryIncomplete =
    discoveryTruncated || budget.hadReadError || Boolean(budget.signal?.aborted)
  const cacheable = !truncated && !budget.hadReadError && !budget.signal?.aborted
  if (projects.length === 0) {
    return { config: null, cacheable, discoveryIncomplete }
  }
  const [root, ...rest] = projects
  const merged = mergeTsconfigConfigs(root, rest)
  const ignoreCase = isCaseInsensitiveRuntimeRoot(ctx.worktreePath)
  // Without `importerRelativePath`, a graph with references cannot identify the owning project.
  const rules =
    rest.length === 0 ? merged.rules : merged.rules.map((rule) => ({ ...rule, isExclusive: false }))
  return {
    config: { ...merged, rules, projects, ...(ignoreCase ? { ignoreCase: true } : {}) },
    cacheable,
    discoveryIncomplete
  }
}

async function loadTsconfigUncached(
  ctx: GraphCtx
): Promise<{ config: TsconfigPathsConfig; cacheable: boolean; discoveryIncomplete: boolean }> {
  let sawTransportError = false
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    if (ctx.budget.signal?.aborted) {
      return { config: EMPTY_CONFIG, cacheable: false, discoveryIncomplete: true }
    }
    const fileData = await ctx.readFile(joinWorktreePath(ctx.worktreePath, name)).catch(() => {
      sawTransportError = true
      return null
    })
    if (!fileData || fileData.isBinary || fileData.content.length > MAX_TSCONFIG_BYTES) {
      continue
    }
    const loaded = await loadTsconfigGraphFromEntry(ctx, name, fileData.content)
    if (loaded.config) {
      return {
        config: loaded.config,
        cacheable: loaded.cacheable && !sawTransportError,
        discoveryIncomplete: sawTransportError || Boolean(loaded.discoveryIncomplete)
      }
    }
    sawTransportError ||= !loaded.cacheable
  }
  const discoveryIncomplete = sawTransportError || Boolean(ctx.budget.signal?.aborted)
  return { config: EMPTY_CONFIG, cacheable: !discoveryIncomplete, discoveryIncomplete }
}

/** Loads & caches `tsconfig.json` / `jsconfig.json` paths (with extends, references, and ancestor discovery). */
export async function loadWorktreeTsconfigPaths(
  worktreePath: string,
  readFile: TsconfigReadFile,
  cacheScopeKey = 'local',
  options?: LoadWorktreeTsconfigOptions
): Promise<TsconfigPathsConfig> {
  if (options?.signal?.aborted) {
    return EMPTY_CONFIG
  }
  const key = `${cacheScopeKey}\0${worktreePath}`
  let rootConfig = configCache.get(key)
  if (!rootConfig) {
    const shareFlight = !options?.signal && !options?.passive
    let flight = inFlightLoads.get(key)
    if (!flight) {
      const generation = ++nextLoadGeneration
      setBoundedGeneration(configCacheGenerations, key, generation, CACHE_MAX_WORKTREES * 4)
      const ctx: GraphCtx = { worktreePath, readFile, budget: makeBudget(options) }
      const run = loadTsconfigUncached(ctx).then(({ config, cacheable, discoveryIncomplete }) => {
        if (!cacheable) {
          return {
            ...config,
            incomplete: true,
            ...(!discoveryIncomplete ? { incompleteFromUnhandledExtendsOnly: true } : {})
          }
        }
        if (configCacheGenerations.get(key) === generation) {
          configCache.set(key, config)
        }
        return config
      })
      flight = shareFlight ? run.finally(() => inFlightLoads.delete(key)) : run
      if (shareFlight) {
        inFlightLoads.set(key, flight)
      }
    }
    rootConfig = await flight
    if (options?.signal?.aborted) {
      return EMPTY_CONFIG
    }
  }
  if (!options?.importerRelativePath) {
    return rootConfig
  }
  const loadGraph = (configPath: string) =>
    loadTsconfigGraphFromEntry({ worktreePath, readFile, budget: makeBudget(options) }, configPath)
  const ancestor = await loadOwningAncestorConfig({
    ...options,
    worktreePath,
    readFile,
    cacheScopeKey,
    rootConfig,
    importerRelativePath: options.importerRelativePath,
    loadGraph
  })
  if (options?.signal?.aborted) {
    return EMPTY_CONFIG
  }
  if (ancestor.withheld) {
    return { ...EMPTY_CONFIG, incomplete: true }
  }
  const incomplete = Boolean(rootConfig.incomplete || ancestor.incomplete)
  const rootUnhandledOnly =
    !rootConfig.incomplete || rootConfig.incompleteFromUnhandledExtendsOnly === true
  const unhandledOnly = incomplete && rootUnhandledOnly && !ancestor.discoveryIncomplete
  const incompleteMeta = incomplete
    ? {
        incomplete: true,
        ...(unhandledOnly ? { incompleteFromUnhandledExtendsOnly: true } : {})
      }
    : {}
  if (!ancestor.config) {
    return incomplete ? { ...rootConfig, ...incompleteMeta } : rootConfig
  }
  const ignoreCase = isCaseInsensitiveRuntimeRoot(worktreePath)
  return {
    ...mergeTsconfigConfigs(ancestor.config, [rootConfig]),
    projects: mergeUniqueByPath(ancestor.config.projects, rootConfig.projects, ignoreCase),
    ...(ignoreCase ? { ignoreCase: true } : {}),
    ...incompleteMeta
  }
}
