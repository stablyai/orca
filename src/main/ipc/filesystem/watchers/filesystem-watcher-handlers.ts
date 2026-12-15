import { ipcMain } from 'electron'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { watcherLifecycleState } from './filesystem-watcher-lifecycle-state'
import type * as FilesystemWatcherLocalSubscription from './filesystem-watcher-local-subscription'
import type { WatchWorktreeResult } from '../../../../shared/file-watch/watch-worktree-result'
import type {
  FsChangedPayload,
  UnwatchWorktreeArgs,
  WatchWorktreeArgs
} from '../../../../shared/file-watch/filesystem-change-event'
import { PATH_ACCESS_DENIED_MESSAGE } from '../access/filesystem-auth'
import { resolveLocalFileRequestPath } from '../access/local-file-access-resolution'
import { isSafeLocalDocumentWatchPath } from './filesystem-watcher-paths'

let localSubscriptionModule: typeof FilesystemWatcherLocalSubscription | null = null

export function registerFilesystemWatcherHandlers(store?: RuntimeStore): void {
  ipcMain.handle(
    'fs:watchWorktree',
    async (event, args: WatchWorktreeArgs): Promise<WatchWorktreeResult | undefined> => {
      // Remote workspaces watch through runtime streams; local IPC has no SSH filesystem transport.
      if (args.connectionId) {
        return undefined
      }
      const { worktreePath, documentPath: doc, access } = args
      if (doc !== undefined) {
        const scope = access?.kind === 'user-file' ? ({ kind: 'user-file' } as const) : undefined
        if (
          !isSafeLocalDocumentWatchPath(doc) ||
          !store ||
          !isSafeLocalDocumentWatchPath(await resolveLocalFileRequestPath(doc, scope, store))
        ) {
          throw new Error(PATH_ACCESS_DENIED_MESSAGE)
        }
      }
      // Reopen for post-shutdown attachment; older callers retain the retired generation.
      watcherLifecycleState.localWatchersClosed = false
      localSubscriptionModule ??= await import('./filesystem-watcher-local-subscription')
      await localSubscriptionModule.subscribeLocalWatcher(
        worktreePath,
        event.sender,
        undefined,
        undefined,
        doc
      )
      // Why: an unwatchable or capacity-deferred root resolves the same way, so callers that hand off coverage need the outcome.
      return localSubscriptionModule.localWatchResultFor(worktreePath, event.sender.id, doc)
    }
  )

  ipcMain.handle(
    'fs:unwatchWorktree',
    (event, args: UnwatchWorktreeArgs): FsChangedPayload | undefined => {
      if (args.connectionId) {
        return undefined
      }
      return localSubscriptionModule?.unsubscribeLocalWatcher(
        args.worktreePath,
        event.sender.id,
        args.handOver === true,
        args.documentPath
      )
    }
  )
}
