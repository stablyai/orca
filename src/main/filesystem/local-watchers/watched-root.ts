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
  /** Where `rootPath` led when its native watch was installed or last checked; unset for WSL polls. */
  resolvedPath?: string
}
