import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { SearchResult } from '../../../../shared/file-search/code-search-types'
import {
  createLatestTextSearches,
  type TextSearchRequest
} from '../../../filesystem/search/latest-text-searches'
import { createSenderScopedRequestCancellations } from '../../renderer-requests/sender-scoped-request-cancellation'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

export function registerFilesystemContentSearchHandler(
  { store }: Pick<FilesystemHandlerContext, 'store'>,
  ipc: IpcHandleRegistrar
): void {
  const cancellations = createSenderScopedRequestCancellations()
  const searchText = createLatestTextSearches(store)
  ipc.handle('fs:cancelSearch', (event, args: { requestToken: string }) => {
    cancellations.cancel(event, args.requestToken)
  })

  ipc.handle('fs:search', async (event, args: TextSearchRequest): Promise<SearchResult> => {
    const controller = cancellations.begin(event, args.requestToken)
    try {
      return await searchText(event.sender, args, controller?.signal)
    } finally {
      cancellations.finish(event, args.requestToken, controller)
    }
  })
}
