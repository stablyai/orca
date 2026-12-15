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
import {
  addCancelledInstallWaiter,
  forgetCancelledInstallWaiter,
  registerWatcherSenderCleanup,
  takeCancelledInstallWaiter
} from './filesystem-watcher-listener-lifecycle'
import { isCurrentWatcherSender } from './filesystem-watcher-sender-lifetime'
import {
  getLocalWatcherRoot,
  isSafeLocalDocumentWatchPath,
  resolveSafeLocalDocumentPath
} from './filesystem-watcher-paths'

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
      if (doc !== undefined && (!isSafeLocalDocumentWatchPath(doc) || !store)) {
        throw new Error(PATH_ACCESS_DENIED_MESSAGE)
      }
      // Reopen synchronously before any await so shutdown/unwatch racing with auth is never undone.
      watcherLifecycleState.localWatchersClosed = false
      const generation = watcherLifecycleState.localWatcherLifecycleGeneration
      const senderSignal = registerWatcherSenderCleanup(event.sender)
      if (doc !== undefined) {
        const target = getLocalWatcherRoot(worktreePath, doc)
        const waiters = watcherLifecycleState.cancelledLocalInstallWaiters
        const authToken = addCancelledInstallWaiter(
          waiters,
          target.key,
          event.sender,
          target.documentPath
        )
        let resolved: string
        try {
          const scope = access?.kind === 'user-file' ? ({ kind: 'user-file' } as const) : undefined
          resolved = await resolveLocalFileRequestPath(doc, scope, store!)
          if (!(await resolveSafeLocalDocumentPath(resolved))) {
            throw new Error(PATH_ACCESS_DENIED_MESSAGE)
          }
        } catch (error) {
          takeCancelledInstallWaiter(waiters, target.key, event.sender.id, authToken)
          throw error
        }
        const stillWanted = takeCancelledInstallWaiter(
          waiters,
          target.key,
          event.sender.id,
          authToken
        )
        if (
          !stillWanted ||
          watcherLifecycleState.localWatchersClosed ||
          generation !== watcherLifecycleState.localWatcherLifecycleGeneration ||
          !isCurrentWatcherSender(event.sender, senderSignal)
        ) {
          return 'unavailable'
        }
      }
      localSubscriptionModule ??= await import('./filesystem-watcher-local-subscription')
      await localSubscriptionModule.subscribeLocalWatcher(
        worktreePath,
        event.sender,
        generation,
        senderSignal,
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
      if (args.documentPath !== undefined && !localSubscriptionModule) {
        const { key } = getLocalWatcherRoot(args.worktreePath, args.documentPath)
        forgetCancelledInstallWaiter(
          watcherLifecycleState.cancelledLocalInstallWaiters,
          key,
          event.sender.id
        )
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
