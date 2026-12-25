import {
  QUICK_OPEN_SEARCH_VERSION,
  getPreparedQuickOpenFiles,
  isQuickOpenQueryTooLarge,
  rankQuickOpenFilesWithTotalCount
} from '../../../../shared/quick-open/quick-open-path-search'
import type { RuntimeFileListResult } from '../../../../shared/file-listing/runtime-file-list'
import type { SearchOptions, SearchResult } from '../../../../shared/file-search/code-search-types'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { listQuickOpenFiles } from '../../../ipc/filesystem/search/filesystem-list-files'
import { searchQuickOpenFilePaths as searchHostQuickOpenFilePaths } from '../../../ipc/filesystem/search/filesystem-search-file-paths'
import { isMobileBinaryPath, isSafeMobileRelativePath } from '../mobile-file-kind'
import {
  requireRuntimeFileProvider,
  runtimeFileRouteForTarget,
  type RuntimeLocalFileHost,
  type ResolvedRuntimeFileTarget
} from '../file-target'
import { getRuntimePathBasename } from '../../../../shared/file-access/cross-platform-path'
import { RuntimeMobileFilePathSearchCache } from './mobile-path-search'
import { isChatScratchWorktreeId } from '../chat-scratch-file-root'
import {
  BROWSER_SCREENSHOT_DIR,
  COMPUTER_SCREENSHOT_DIR
} from '../../../native-chat/conversation-files/native-chat-scratch-folder'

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
    limit: number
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
        truncated: safePaths.length > MOBILE_FILE_PATH_SEARCH_CACHE_LIMIT
      }
    })
    // The prepared index and prefix narrowing are keyed by this cached array, so a reloaded inventory starts fresh.
    const matches = rankQuickOpenFilesWithTotalCount(
      query,
      getPreparedQuickOpenFiles(inventory.paths),
      limit
    )
    return {
      worktree: worktree.id,
      rootPath: worktree.path,
      files: matches.results.map(({ path: relativePath }) => ({
        relativePath,
        basename: getRuntimePathBasename(relativePath, 'posix'),
        kind: isMobileBinaryPath(relativePath) ? ('binary' as const) : ('text' as const)
      })),
      totalCount: matches.totalCount,
      truncated: inventory.truncated || matches.totalCount > limit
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
    // Recursive text search only authorizes the root, not each file it reads.
    const search = { ...options, rootPath: target.worktree.path }
    if (isChatScratchWorktreeId(target.worktree.id)) {
      search.excludePattern = [
        `/.${BROWSER_SCREENSHOT_DIR}`,
        `/.${COMPUTER_SCREENSHOT_DIR}`,
        options.excludePattern
      ].join(',')
    }
    return provider.search(search, requestOptions)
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
