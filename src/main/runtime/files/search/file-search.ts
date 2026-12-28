import {
  QUICK_OPEN_SEARCH_VERSION,
  getPreparedQuickOpenFiles,
  isQuickOpenQueryTooLarge,
  rankQuickOpenFilesWithTotalCount
} from '#shared/quick-open/quick-open-path-search'
import type { RuntimeFileListResult } from '#shared/file-listing/runtime-file-list'
import type { SearchOptions, SearchResult } from '#shared/file-search/code-search-types'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { listQuickOpenFiles } from '../../../filesystem/search/filesystem-list-files'
import {
  searchQuickOpenFilePaths as searchHostQuickOpenFilePaths,
  type QuickOpenFilePathSearchResult
} from '../../../filesystem/search/filesystem-search-file-paths'
import { isMobileBinaryPath, isSafeMobileRelativePath } from '../mobile-file-kind'
import {
  requireRuntimeFileProvider,
  runtimeFileRouteForTarget,
  type RuntimeLocalFileHost,
  type ResolvedRuntimeFileTarget
} from '../file-target'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { RuntimeMobileFilePathSearchCache } from './mobile-path-search'

const MOBILE_FILE_LIST_LIMIT = 5000

const MOBILE_FILE_PATH_SEARCH_CACHE_LIMIT = 20_000

const MOBILE_FILE_PATH_SEARCH_CACHE_ENTRIES = 8

const MOBILE_FILE_PATH_SEARCH_CACHE_TTL_MS = 30_000

type RuntimeFileSearchTarget = {
  worktree: Pick<ResolvedRuntimeFileTarget['worktree'], 'id' | 'path'>
  executionHostId: ResolvedRuntimeFileTarget['executionHostId']
}

export type RuntimeFileSearchHost = {
  requireStore: RuntimeLocalFileHost['requireStore']
  resolveRuntimeFileTarget(selector: string): Promise<RuntimeFileSearchTarget>
}

export class RuntimeFileSearch {
  private readonly mobileFilePathSearchCache = new RuntimeMobileFilePathSearchCache(
    MOBILE_FILE_PATH_SEARCH_CACHE_ENTRIES,
    MOBILE_FILE_PATH_SEARCH_CACHE_TTL_MS
  )

  private readonly mobileSearches = new Map<string, AbortController>()

  constructor(private readonly host: RuntimeFileSearchHost) {}

  async listMobileFiles(
    worktreeSelector: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<RuntimeFileListResult> {
    const store = this.host.requireStore()
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    const route = runtimeFileRouteForTarget(target)
    // Unsupported SSH hosts return empty, never this machine's files.
    const files =
      route.kind === 'ssh'
        ? []
        : await listQuickOpenFiles(
            worktree.path,
            store,
            undefined,
            options.signal,
            MOBILE_FILE_LIST_LIMIT + 1
          )
    const entries = files
      .filter((relativePath) => isSafeMobileRelativePath(relativePath))
      .sort((a, b) => a.localeCompare(b))
      .slice(0, MOBILE_FILE_LIST_LIMIT)
      .map((relativePath) => ({
        relativePath,
        basename: getRuntimePathBasename(relativePath, 'posix'),
        kind: isMobileBinaryPath(relativePath) ? ('binary' as const) : ('text' as const)
      }))

    return {
      worktree: worktree.id,
      rootPath: worktree.path,
      files: entries,
      totalCount: files.length,
      truncated: files.length > MOBILE_FILE_LIST_LIMIT
    }
  }

  async searchMobileFilePaths(
    worktreeSelector: string,
    query: string,
    limit: number,
    caller: { signal?: AbortSignal; connectionId?: string } = {}
  ): Promise<RuntimeFileListResult> {
    const search = this.replaceMobileSearch(worktreeSelector, caller.connectionId)
    try {
      return await this.findMobileFilePaths(
        worktreeSelector,
        query,
        limit,
        caller.signal ? AbortSignal.any([caller.signal, search.signal]) : search.signal
      )
    } finally {
      search.release()
    }
  }

  /** The phone sends no cancel: its newer search ends the one it no longer waits for. */
  private replaceMobileSearch(worktreeSelector: string, connectionId: string | undefined) {
    const controller = new AbortController()
    const key = `${connectionId}:${worktreeSelector}`
    if (connectionId !== undefined) {
      this.mobileSearches.get(key)?.abort()
      this.mobileSearches.set(key, controller)
    }
    return {
      signal: controller.signal,
      release: () => {
        if (this.mobileSearches.get(key) === controller) {
          this.mobileSearches.delete(key)
        }
      }
    }
  }

  private async findMobileFilePaths(
    worktreeSelector: string,
    query: string,
    limit: number,
    signal: AbortSignal
  ): Promise<RuntimeFileListResult> {
    const store = this.host.requireStore()
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    const route = runtimeFileRouteForTarget(target)
    // Identical paths exist on multiple hosts; resolved-host identity must partition the cache.
    const cacheKey = `${target.executionHostId}:${worktree.id}:${worktree.path}`
    const inventory = await this.mobileFilePathSearchCache.get(cacheKey, async () => {
      const listed =
        route.kind === 'ssh'
          ? []
          : await listQuickOpenFiles(
              worktree.path,
              store,
              undefined,
              undefined,
              MOBILE_FILE_PATH_SEARCH_CACHE_LIMIT + 1
            )
      const safePaths = listed
        .filter((relativePath) => isSafeMobileRelativePath(relativePath))
        .sort((a, b) => a.localeCompare(b))
      return {
        paths: safePaths.slice(0, MOBILE_FILE_PATH_SEARCH_CACHE_LIMIT),
        totalCount: safePaths.length,
        truncated: listed.length > MOBILE_FILE_PATH_SEARCH_CACHE_LIMIT
      }
    })
    const rankInventory = (): QuickOpenFilePathSearchResult => {
      // The prepared index and prefix narrowing are keyed by this cached array, so a reloaded inventory starts fresh.
      const matches = rankQuickOpenFilesWithTotalCount(
        query,
        getPreparedQuickOpenFiles(inventory.paths),
        limit
      )
      return {
        paths: matches.results.map(({ path }) => path),
        totalCount: matches.totalCount,
        truncated: inventory.truncated || matches.totalCount > limit
      }
    }
    // A capped inventory misses files; if the full scan fails, its own matches are better than none.
    const found =
      inventory.truncated && query.trim()
        ? await searchHostQuickOpenFilePaths(worktree.path, store, {
            query,
            limit,
            signal
          }).catch(() => {
            throwIfSignalAborted(signal)
            return rankInventory()
          })
        : rankInventory()
    return {
      worktree: worktree.id,
      rootPath: worktree.path,
      files: found.paths
        .filter((relativePath) => isSafeMobileRelativePath(relativePath))
        .map((relativePath) => ({
          relativePath,
          basename: getRuntimePathBasename(relativePath, 'posix'),
          kind: isMobileBinaryPath(relativePath) ? ('binary' as const) : ('text' as const)
        })),
      totalCount: found.totalCount,
      truncated: found.truncated
    }
  }

  async searchQuickOpenFilePaths(
    worktreeSelector: string,
    query: string,
    limit: number,
    excludePaths?: string[],
    signal?: AbortSignal,
    options: {
      includeIgnored?: boolean
      followSymlinks?: boolean
      allowLegacyIncludeIgnored?: boolean
      scopePath?: string
      hideDotfiles?: boolean
    } = {}
  ): Promise<RuntimeFileListResult> {
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    const route = runtimeFileRouteForTarget(target)
    const quickOpenSearchVersion = route.kind === 'ssh' ? 0 : QUICK_OPEN_SEARCH_VERSION
    const result =
      !query.trim() || isQuickOpenQueryTooLarge(query) || route.kind === 'ssh'
        ? { paths: [], totalCount: 0, truncated: false }
        : await searchHostQuickOpenFilePaths(worktree.path, this.host.requireStore(), {
            ...options,
            query,
            limit,
            excludePaths,
            signal
          })
    return {
      worktree: worktree.id,
      rootPath: worktree.path,
      files: result.paths.map((relativePath) => ({
        relativePath,
        basename: getRuntimePathBasename(relativePath, 'posix'),
        kind: isMobileBinaryPath(relativePath) ? ('binary' as const) : ('text' as const)
      })),
      totalCount: result.totalCount,
      quickOpenSearchVersion,
      truncated: result.truncated
    }
  }

  async searchRuntimeFiles(
    worktreeSelector: string,
    options: Omit<SearchOptions, 'rootPath'>,
    requestOptions: { signal?: AbortSignal } = {}
  ): Promise<SearchResult> {
    throwIfSignalAborted(requestOptions.signal)
    const target = await waitForPromiseWithSignal(
      this.host.resolveRuntimeFileTarget(worktreeSelector),
      requestOptions.signal
    )
    throwIfSignalAborted(requestOptions.signal)
    const provider = requireRuntimeFileProvider(target, {
      requireStore: () => this.host.requireStore()
    })
    return provider.search({ ...options, rootPath: target.worktree.path }, requestOptions)
  }

  async listRuntimeFiles(
    worktreeSelector: string,
    options: {
      candidatePaths?: string[]
      includeIgnored?: boolean
      followSymlinks?: boolean
      excludePaths?: string[]
      maxContentBytes?: number
      maxResults?: number
      signal?: AbortSignal
    } = {}
  ): Promise<string[]> {
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const route = runtimeFileRouteForTarget(target)
    if (route.kind === 'ssh') {
      return []
    }
    return listQuickOpenFiles(
      target.worktree.path,
      this.host.requireStore(),
      options.excludePaths,
      options.signal,
      options.maxResults,
      options.maxContentBytes,
      undefined,
      options
    )
  }
}
