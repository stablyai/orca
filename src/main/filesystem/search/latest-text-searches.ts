import type { ChildProcess } from 'node:child_process'
import type { SearchOptions, SearchResult } from '#shared/file-search/code-search-types'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import type { Store } from '../../persistence/loading-store/store'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import { stopBundledRipgrep } from '../../ripgrep/bundled-ripgrep-stop'
import { runBundledRipgrepTextSearch } from '../../ripgrep/bundled-ripgrep-text-search'
import { assertBundledRipgrepRootDistroRunning } from '../../ripgrep/bundled-ripgrep-wsl-distro-gate'
import { resolveBundledRipgrepWslRouting } from '../../ripgrep/bundled-ripgrep-wsl-routing'
import { getLocalGitOptionsForRegisteredWorktree } from '../../workspaces/execution-host/local-worktree-runtime-options'
import { resolveDesktopAuthorizedPath } from '../access/local-file-access-resolution'

const VALID_SEARCH_LANES = new Set(['sidebar', 'navigation', 'quick-open'])

export type TextSearchRequest = SearchOptions & { connectionId?: string; requestToken?: string }

/** Text searches on this machine; a new one stops the one still running for its window, lane and folder. */
export function createLatestTextSearches(
  store: Store
): (
  sender: { readonly id: number },
  args: TextSearchRequest,
  signal?: AbortSignal
) => Promise<SearchResult> {
  const runningSearches = new Map<string, ChildProcess>()
  const newestSearches = new Map<string, { order: number; signal?: AbortSignal }>()
  let lastOrder = 0

  return async (sender, args, signal) => {
    // Taken before the folder checks, which can finish in another order.
    const search = { order: ++lastOrder, signal }
    const {
      requestToken: _requestToken,
      connectionId: _connectionId,
      searchLane,
      ...options
    } = args
    throwIfSignalAborted(signal)
    if (args.connectionId) {
      throw new SshHostNotServedError(args.connectionId)
    }
    await assertBundledRipgrepRootDistroRunning(args.rootPath, store)
    const rootPath = await waitForPromiseWithSignal(
      resolveDesktopAuthorizedPath(args.rootPath, store),
      signal
    )
    throwIfSignalAborted(signal)
    const localGitOptions = getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath)
    const lane =
      typeof searchLane === 'string' && VALID_SEARCH_LANES.has(searchLane) ? searchLane : 'default'
    const searchKey = `${sender.id}:${lane}:${rootPath}`
    const { wslDistro, wslDistroForOutput } = resolveBundledRipgrepWslRouting(
      rootPath,
      localGitOptions.wslDistro
    )

    const newest = newestSearches.get(searchKey)
    if (!newest || newest.order < search.order || newest.signal?.aborted) {
      const previousChild = runningSearches.get(searchKey)
      if (previousChild) {
        stopBundledRipgrep(previousChild, Boolean(wslDistroForOutput))
      }
      newestSearches.set(searchKey, search)
    }
    return await runBundledRipgrepTextSearch({
      options,
      rootPath,
      resultRootPath: args.rootPath,
      wslDistro,
      wslDistroForOutput,
      signal,
      onSpawn: (child) => {
        // A newer search may have started while this one was checking its folder.
        if (newestSearches.get(searchKey) !== search) {
          stopBundledRipgrep(child, Boolean(wslDistroForOutput))
          return () => undefined
        }
        runningSearches.set(searchKey, child)
        return () => {
          if (runningSearches.get(searchKey) === child) {
            runningSearches.delete(searchKey)
          }
        }
      }
    }).finally(() => {
      if (newestSearches.get(searchKey) === search) {
        newestSearches.delete(searchKey)
      }
    })
  }
}
