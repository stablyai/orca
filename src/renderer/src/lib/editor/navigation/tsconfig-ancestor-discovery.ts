import { createTimedLruCache } from './definition-candidate-ranking'
import { joinWorktreePath } from './import-candidate-paths'
import { ancestorDirsBelowRoot, setBoundedGeneration } from './tsconfig-config-dir'
import { MAX_TSCONFIG_BYTES, type TsconfigPathsConfig } from './tsconfig-paths-resolver'
import { selectOwningProjectsForFile } from './tsconfig-project-ownership'
import { isCaseInsensitiveRuntimeRoot } from '../../../../../shared/file-access/cross-platform-path'

export type TsconfigPathsProbe = (filePaths: string[]) => Promise<(boolean | null)[]>

export type LoadedTsconfigGraph = {
  config: TsconfigPathsConfig | null
  cacheable: boolean
  discoveryIncomplete?: boolean
}

export type AncestorDiscoveryResult = {
  config: TsconfigPathsConfig | null
  incomplete: boolean
  discoveryIncomplete?: boolean
  withheld?: boolean
}

type AncestorReadFile = (
  filePath: string
) => Promise<{ content: string; isBinary?: boolean } | null>

const CACHE_MAX_WORKTREES = 32
const CACHE_TTL_MS = 30_000

const ancestorCache = createTimedLruCache<TsconfigPathsConfig>(
  CACHE_MAX_WORKTREES * 4,
  CACHE_TTL_MS
)
const ancestorProbeCache = createTimedLruCache<readonly string[]>(
  CACHE_MAX_WORKTREES * 8,
  CACHE_TTL_MS
)
const ancestorMissingCache = createTimedLruCache<boolean>(CACHE_MAX_WORKTREES * 32, CACHE_TTL_MS)
const ancestorCacheGenerations = new Map<string, number>()
const ancestorProbeGenerations = new Map<string, number>()
let nextAncestorGeneration = 0

export function clearTsconfigAncestorCaches(): void {
  ancestorCache.clear()
  ancestorProbeCache.clear()
  ancestorMissingCache.clear()
  ancestorCacheGenerations.clear()
  ancestorProbeGenerations.clear()
}

async function probeAncestorCandidates(args: {
  worktreePath: string
  cacheScopeKey: string
  readFile: AncestorReadFile
  probeKey: string
  candidates: readonly string[]
  pathsExist?: (filePaths: string[]) => Promise<boolean[]>
  probePathsExist?: TsconfigPathsProbe
  signal?: AbortSignal
}): Promise<{ existing: readonly string[]; indeterminate: boolean }> {
  const {
    worktreePath,
    cacheScopeKey,
    readFile,
    probeKey,
    candidates,
    pathsExist,
    probePathsExist,
    signal
  } = args
  const cachedProbe = ancestorProbeCache.get(probeKey)
  if (cachedProbe !== undefined) {
    return { existing: cachedProbe, indeterminate: false }
  }
  const probeGen = ++nextAncestorGeneration
  setBoundedGeneration(ancestorProbeGenerations, probeKey, probeGen, CACHE_MAX_WORKTREES * 16)
  let indeterminate = false
  const existing: string[] = []
  const confirmedMissing: string[] = []
  if (probePathsExist) {
    try {
      const rows = await probePathsExist(
        candidates.map((rel) => joinWorktreePath(worktreePath, rel))
      )
      if (rows.length < candidates.length) {
        indeterminate = true
      }
      for (let i = 0; i < candidates.length; i += 1) {
        const entry = rows[i]
        if (entry === true) {
          existing.push(candidates[i])
        } else if (entry === false) {
          confirmedMissing.push(candidates[i])
        } else {
          indeterminate = true
        }
      }
    } catch {
      indeterminate = true
    }
  } else if (pathsExist) {
    try {
      const rows = await pathsExist(candidates.map((rel) => joinWorktreePath(worktreePath, rel)))
      if (rows.length < candidates.length) {
        indeterminate = true
      }
      for (let i = 0; i < candidates.length; i += 1) {
        if (rows[i] === true) {
          existing.push(candidates[i])
        } else if (!indeterminate && rows[i] === false) {
          confirmedMissing.push(candidates[i])
        }
      }
    } catch {
      indeterminate = true
    }
  } else {
    for (const rel of candidates) {
      if (signal?.aborted) {
        indeterminate = true
        break
      }
      try {
        const data = await readFile(joinWorktreePath(worktreePath, rel))
        if (data === null) {
          confirmedMissing.push(rel)
        } else if (!data.isBinary && data.content.length <= MAX_TSCONFIG_BYTES) {
          existing.push(rel)
        }
      } catch {
        indeterminate = true
      }
    }
  }
  if (!signal?.aborted && ancestorProbeGenerations.get(probeKey) === probeGen) {
    for (const rel of existing) {
      ancestorMissingCache.set(`${cacheScopeKey}\0${worktreePath}\0${rel}`, false)
    }
    for (const rel of confirmedMissing) {
      ancestorMissingCache.set(`${cacheScopeKey}\0${worktreePath}\0${rel}`, true)
    }
    if (!indeterminate) {
      ancestorProbeCache.set(probeKey, existing)
    }
  }
  return { existing, indeterminate }
}

/** Discovers the nearest unreferenced ancestor tsconfig/jsconfig graph owning `importerRelativePath`. */
export async function loadOwningAncestorConfig(args: {
  worktreePath: string
  readFile: AncestorReadFile
  cacheScopeKey: string
  rootConfig: TsconfigPathsConfig
  importerRelativePath: string
  pathsExist?: (filePaths: string[]) => Promise<boolean[]>
  probePathsExist?: TsconfigPathsProbe
  signal?: AbortSignal
  passive?: boolean
  loadGraph: (configPath: string) => Promise<LoadedTsconfigGraph>
}): Promise<AncestorDiscoveryResult> {
  const {
    worktreePath,
    readFile,
    cacheScopeKey,
    rootConfig,
    importerRelativePath,
    pathsExist,
    probePathsExist,
    signal,
    passive,
    loadGraph
  } = args
  if (signal?.aborted) {
    return { config: null, incomplete: true, discoveryIncomplete: true }
  }
  const ignoreCase = isCaseInsensitiveRuntimeRoot(worktreePath)
  const ownershipOptions = ignoreCase ? { ignoreCase: true } : undefined
  const keyPath = (rel: string): string => (ignoreCase ? rel.toLowerCase() : rel)
  const rootProjects = rootConfig.projects ?? []
  // Skip already-loaded config paths, not whole directories (a tooling config doesn't own the dir).
  const knownPaths = new Set(rootProjects.map((project) => keyPath(project.configPath)))
  const candidates: string[] = []
  const { dirs, truncated: ancestorTruncated } = ancestorDirsBelowRoot(importerRelativePath)
  for (const dir of dirs) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const rel = `${dir}/${name}`
      if (!knownPaths.has(keyPath(rel))) {
        candidates.push(rel)
      }
    }
  }
  if (candidates.length === 0) {
    return { config: null, incomplete: ancestorTruncated, discoveryIncomplete: ancestorTruncated }
  }
  const probeKey = `${cacheScopeKey}\0${worktreePath}\0${candidates.join('\0')}`
  const cachedProbe = ancestorProbeCache.get(probeKey)
  if (cachedProbe !== undefined) {
    if (cachedProbe.length === 0) {
      return {
        config: null,
        incomplete: ancestorTruncated,
        discoveryIncomplete: ancestorTruncated
      }
    }
    let firstCached: TsconfigPathsConfig | null = null
    let sawUncached = false
    for (const candidate of cachedProbe) {
      const cachedGraph = ancestorCache.get(`${cacheScopeKey}\0${worktreePath}\0${candidate}`)
      if (!cachedGraph) {
        sawUncached = true
        break
      }
      firstCached ??= cachedGraph
      if (
        selectOwningProjectsForFile(
          cachedGraph.projects ?? [],
          importerRelativePath,
          ownershipOptions
        ).length > 0
      ) {
        return { config: cachedGraph, incomplete: false }
      }
    }
    if (!sawUncached) {
      return {
        config: firstCached,
        incomplete: ancestorTruncated,
        discoveryIncomplete: ancestorTruncated
      }
    }
  } else if (passive) {
    let sawUncheckedNearer = false
    for (const candidate of candidates) {
      const candidateKey = `${cacheScopeKey}\0${worktreePath}\0${candidate}`
      const cachedGraph = ancestorCache.get(candidateKey)
      if (
        cachedGraph &&
        selectOwningProjectsForFile(
          cachedGraph.projects ?? [],
          importerRelativePath,
          ownershipOptions
        ).length > 0
      ) {
        return sawUncheckedNearer
          ? { config: null, incomplete: true, discoveryIncomplete: true, withheld: true }
          : { config: cachedGraph, incomplete: false }
      }
      if (!cachedGraph && ancestorMissingCache.get(candidateKey) !== true) {
        sawUncheckedNearer = true
      }
    }
    if (
      selectOwningProjectsForFile(rootProjects, importerRelativePath, ownershipOptions).length > 0
    ) {
      return { config: null, incomplete: true, discoveryIncomplete: true }
    }
  }
  const probe = await probeAncestorCandidates({
    worktreePath,
    cacheScopeKey,
    readFile,
    probeKey,
    candidates,
    pathsExist,
    probePathsExist,
    signal
  })
  if (signal?.aborted) {
    return { config: null, incomplete: true, discoveryIncomplete: true }
  }
  let incomplete = probe.indeterminate
  let discoveryIncomplete = probe.indeterminate
  let firstLoaded: TsconfigPathsConfig | null = null
  for (const candidate of probe.existing) {
    if (signal?.aborted) {
      return { config: null, incomplete: true, discoveryIncomplete: true }
    }
    const key = `${cacheScopeKey}\0${worktreePath}\0${candidate}`
    let graph = ancestorCache.get(key)
    if (!graph) {
      const loadGen = ++nextAncestorGeneration
      setBoundedGeneration(ancestorCacheGenerations, key, loadGen, CACHE_MAX_WORKTREES * 8)
      const loaded = await loadGraph(candidate)
      if (signal?.aborted) {
        return { config: null, incomplete: true, discoveryIncomplete: true }
      }
      if (!loaded.cacheable) {
        incomplete = true
        if (loaded.discoveryIncomplete) {
          discoveryIncomplete = true
        }
      }
      if (!loaded.config) {
        continue
      }
      if (loaded.cacheable && ancestorCacheGenerations.get(key) === loadGen) {
        ancestorCache.set(key, loaded.config)
      }
      graph = loaded.config
    }
    firstLoaded ??= graph
    if (
      selectOwningProjectsForFile(graph.projects ?? [], importerRelativePath, ownershipOptions)
        .length > 0
    ) {
      return { config: graph, incomplete, discoveryIncomplete }
    }
  }
  return {
    config: firstLoaded,
    incomplete: incomplete || ancestorTruncated,
    discoveryIncomplete: discoveryIncomplete || ancestorTruncated
  }
}
