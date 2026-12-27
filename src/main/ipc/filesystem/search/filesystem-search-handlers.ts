import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { listQuickOpenFiles } from '../../../filesystem/search/filesystem-list-files'
import { searchQuickOpenFilePaths } from '../../../filesystem/search/filesystem-search-file-paths'
import {
  isFileNameFilterQueryTooLarge,
  splitFileNameFilterTokens
} from '../../../../shared/file-listing/file-name-filter-tokens'
import { QUICK_OPEN_RESULT_LIMIT } from '../../../../shared/quick-open/quick-open-path-search'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

export function registerFilesystemSearchHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  const { store } = context
  const { listFilesCancellations } = context
  ipc.handle(
    'fs:listFiles',
    async (
      event,
      args: {
        rootPath: string
        connectionId?: string
        excludePaths?: string[]
        requestToken?: string
        maxResults?: number
        candidatePaths?: string[]
        searchQuery?: string
        includeIgnored?: boolean
        allowLegacyIncludeIgnored?: boolean
        followSymlinks?: boolean
        /** Local only: keep paths containing every whitespace-separated word, like the Explorer filter. */
        nameFilter?: string
      }
    ): Promise<string[]> => {
      const controller = listFilesCancellations.begin(event, args.requestToken)
      try {
        // This process serves no SSH targets; preserve the disconnected empty-list contract.
        if (args.connectionId) {
          return []
        }
        if (args.searchQuery) {
          const { paths } = await searchQuickOpenFilePaths(args.rootPath, store, {
            ...args,
            query: args.searchQuery,
            limit: args.maxResults ?? QUICK_OPEN_RESULT_LIMIT,
            signal: controller?.signal
          })
          return paths
        }
        if (args.nameFilter !== undefined && isFileNameFilterQueryTooLarge(args.nameFilter)) {
          return []
        }
        const nameFilterTokens = args.nameFilter ? splitFileNameFilterTokens(args.nameFilter) : []
        return await listQuickOpenFiles(
          args.rootPath,
          store,
          args.excludePaths,
          controller?.signal,
          args.maxResults,
          undefined,
          nameFilterTokens,
          args
        )
      } finally {
        listFilesCancellations.finish(event, args.requestToken, controller)
      }
    }
  )

  ipc.handle('fs:cancelListFiles', (event, args: { requestToken: string }): void => {
    listFilesCancellations.cancel(event, args.requestToken)
  })
}
