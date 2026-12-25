import type { WebContents } from 'electron'
import type { DebouncedBatch } from './filesystem-watcher-batch-control'

export type WatcherSubscription = {
  unsubscribe(): Promise<void>
}

export type WatchedRoot = {
  subscription: WatcherSubscription
  listeners: Map<number, WebContents>
  batch: DebouncedBatch
  // Renderer paths must use real spelling, never folded comparison keys.
  rootPath: string
  /** The real path the native watch covers; unset for WSL polls. */
  watchedPath?: string
  /** Where `rootPath` led when last checked; differs from `watchedPath` once a link on the way was repointed. */
  resolvedPath?: string
}
