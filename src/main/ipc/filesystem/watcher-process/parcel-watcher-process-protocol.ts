export type WatcherProcessEvent = {
  type: 'create' | 'update' | 'delete'
  path: string
  isDirectory?: boolean
  /** Sent ahead of the usual window; see `watchSettleMs`. */
  early?: true
}

export type WatcherProcessSubscribeOptions = {
  ignore?: string[]
  /** Absolute paths Parcel excludes literally, never as globs. */
  ignorePaths?: string[]
  ignoreGlobs?: string[]
  backend?: string
  /** `file`: `dir` is the real path of one regular file, watched without its folder. */
  mode?: 'recursive' | 'shallow' | 'file'
  include?: string[]
}

export type WatcherProcessDeliveryOptions = {
  includeDirectoryMetadata?: boolean
  maxEventsPerBatch?: number
  /** Set only by consumers that group for this long after a first message; the sidecar then sends that message sooner. */
  hostBatchMs?: number
}

export type HostToWatcherMessage =
  | {
      op: 'subscribe'
      id: number
      dir: string
      opts: WatcherProcessSubscribeOptions
      delivery?: WatcherProcessDeliveryOptions
    }
  | { op: 'unsubscribe'; id: number }
  | { op: 'cancel-subscribe'; id: number }

export type WatcherToHostMessage =
  | { op: 'subscribe-started'; id: number }
  | { op: 'subscribed'; id: number }
  | { op: 'subscribe-failed'; id: number; message: string }
  | { op: 'events'; id: number; events: WatcherProcessEvent[]; early?: true }
  | { op: 'overflow'; id: number }
  | { op: 'watch-error'; id: number; message: string }
  | { op: 'cancel-requires-restart'; id: number }
  | { op: 'unsubscribe-failed'; id: number; message: string }
  | { op: 'unsubscribed'; id: number }
  // Internal: child and host always ship in the same build.
  | { op: 'delivery-health'; state: 'healthy' | 'stalled' | 'unknown' }
