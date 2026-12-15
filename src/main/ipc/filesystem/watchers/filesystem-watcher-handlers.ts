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
import { registerWatcherSenderCleanup } from './filesystem-watcher-listener-lifecycle'
import { isCurrentWatcherSender } from './filesystem-watcher-sender-lifetime'
import {
  getLocalWatcherRoot,
  isSafeLocalDocumentWatchPath,
  resolveSafeLocalDocumentPath
} from './filesystem-watcher-paths'

let localSubscriptionModule: typeof FilesystemWatcherLocalSubscription | null = null

function takePendingDocumentAuth(rootKey: string, senderId: number, token: symbol): boolean {
  const tokens = watcherLifecycleState.pendingLocalDocumentAuths.get(rootKey)
  if (tokens?.get(senderId) !== token) {
    return false
  }
  tokens.delete(senderId)
  if (tokens.size === 0) {
    watcherLifecycleState.pendingLocalDocumentAuths.delete(rootKey)
  }
  return true
}

function forgetPendingDocumentAuth(rootKey: string, senderId: number): void {
  const tokens = watcherLifecycleState.pendingLocalDocumentAuths.get(rootKey)
  tokens?.delete(senderId)
  if (tokens?.size === 0) {
    watcherLifecycleState.pendingLocalDocumentAuths.delete(rootKey)
  }
}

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
      let authKey: string | null = null
      let authToken: symbol | null = null
      if (doc !== undefined) {
        authKey = getLocalWatcherRoot(worktreePath, doc).key
        authToken = Symbol('document-auth')
        const tokens =
          watcherLifecycleState.pendingLocalDocumentAuths.get(authKey) ?? new Map<number, symbol>()
        tokens.set(event.sender.id, authToken)
        watcherLifecycleState.pendingLocalDocumentAuths.set(authKey, tokens)
        try {
          if (!(await resolveSafeLocalDocumentPath(doc))) {
            throw new Error(PATH_ACCESS_DENIED_MESSAGE)
          }
          const scope = access?.kind === 'user-file' ? ({ kind: 'user-file' } as const) : undefined
          const resolved = await resolveLocalFileRequestPath(doc, scope, store!)
          if (!isSafeLocalDocumentWatchPath(resolved)) {
            throw new Error(PATH_ACCESS_DENIED_MESSAGE)
          }
          localSubscriptionModule ??= await import('./filesystem-watcher-local-subscription')
        } catch (error) {
          takePendingDocumentAuth(authKey, event.sender.id, authToken)
          throw error
        }
      } else {
        localSubscriptionModule ??= await import('./filesystem-watcher-local-subscription')
      }
      if (authKey !== null && authToken !== null) {
        const stillWanted = takePendingDocumentAuth(authKey, event.sender.id, authToken)
        if (
          !stillWanted ||
          watcherLifecycleState.localWatchersClosed ||
          generation !== watcherLifecycleState.localWatcherLifecycleGeneration ||
          !isCurrentWatcherSender(event.sender, senderSignal)
        ) {
          return 'unavailable'
        }
      }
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
      if (args.documentPath !== undefined) {
        const { key } = getLocalWatcherRoot(args.worktreePath, args.documentPath)
        forgetPendingDocumentAuth(key, event.sender.id)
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
