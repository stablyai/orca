import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { SearchOptions, SearchResult } from '../../../../shared/file-search/code-search-types'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { resolveBundledRipgrepWslRouting } from '../../../ripgrep/bundled-ripgrep-wsl-routing'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { resolveDesktopAuthorizedPath } from '../../../filesystem/access/local-file-access-resolution'
import { createSenderScopedRequestCancellations } from '../../renderer-requests/sender-scoped-request-cancellation'
import { stopBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-stop'
import { runBundledRipgrepTextSearch } from '../../../ripgrep/bundled-ripgrep-text-search'
import { assertBundledRipgrepRootDistroRunning } from '../../../ripgrep/bundled-ripgrep-wsl-distro-gate'
import { getLocalGitOptionsForRegisteredWorktree } from '../../../workspaces/execution-host/local-worktree-runtime-options'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

const VALID_SEARCH_LANES = new Set(['sidebar', 'navigation', 'quick-open'])

export function registerFilesystemContentSearchHandler(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  const { store, activeTextSearches } = context
  const searches = createSenderScopedRequestCancellations()
  const newestSearches = new Map<string, symbol>()
  ipc.handle('fs:cancelSearch', (event, args: { requestToken: string }) => {
    searches.cancel(event, args.requestToken)
  })

  ipc.handle(
    'fs:search',
    async (
      event,
      args: SearchOptions & { connectionId?: string; requestToken?: string }
    ): Promise<SearchResult> => {
      const controller = searches.begin(event, args.requestToken)
      const signal = controller?.signal
      const {
        requestToken: _requestToken,
        connectionId: _connectionId,
        searchLane,
        ...options
      } = args
      try {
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
        const localGitOptions = getLocalGitOptionsForRegisteredWorktree(
          store,
          args.rootPath,
          rootPath
        )
        const lane =
          typeof searchLane === 'string' && VALID_SEARCH_LANES.has(searchLane)
            ? searchLane
            : 'default'
        const searchKey = `${event.sender.id}:${lane}:${rootPath}`
        const { wslDistro, wslDistroForOutput } = resolveBundledRipgrepWslRouting(
          rootPath,
          localGitOptions.wslDistro
        )

        const previousChild = activeTextSearches.get(searchKey)
        if (previousChild) {
          stopBundledRipgrep(previousChild, Boolean(wslDistroForOutput))
        }
        const search = Symbol(searchKey)
        newestSearches.set(searchKey, search)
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
            activeTextSearches.set(searchKey, child)
            return () => {
              if (activeTextSearches.get(searchKey) === child) {
                activeTextSearches.delete(searchKey)
              }
            }
          }
        }).finally(() => {
          if (newestSearches.get(searchKey) === search) {
            newestSearches.delete(searchKey)
          }
        })
      } finally {
        searches.finish(event, args.requestToken, controller)
      }
    }
  )
}
