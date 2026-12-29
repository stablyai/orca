export type WatcherProcessEvent = {
  type: 'create' | 'update' | 'delete'
  path: string
  isDirectory?: boolean
}

export type WatcherProcessSubscribeOptions = {
  ignore?: string[]
  /** Absolute paths Parcel excludes literally, never as globs. */
  ignorePaths?: string[]
  ignoreGlobs?: string[]
  backend?: string
  /** `shallow`: the `include` names; `entries`: any direct child, a `dir` event when its name is unknown;
   *  `file`: `dir` is the real path of one regular file, watched without its folder. */
  mode?: 'recursive' | 'shallow' | 'entries' | 'file'
  include?: string[]
}

export type WatcherProcessDeliveryOptions = {
  includeDirectoryMetadata?: boolean
  maxEventsPerBatch?: number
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
  | { op: 'events'; id: number; events: WatcherProcessEvent[] }
  | { op: 'overflow'; id: number }
  | { op: 'watch-error'; id: number; message: string }
  | { op: 'cancel-requires-restart'; id: number }
  | { op: 'unsubscribe-failed'; id: number; message: string }
  | { op: 'unsubscribed'; id: number }
  // Internal: child and host always ship in the same build.
  | { op: 'delivery-health'; state: 'healthy' | 'stalled' | 'unknown' }
