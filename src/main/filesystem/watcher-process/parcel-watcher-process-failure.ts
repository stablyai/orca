export type WatcherProcessFailureScope = 'subscription' | 'supervisor'

export const WATCHER_ROOT_DELETED = 'File watcher root was deleted'

export type WatcherProcessFailureCode =
  | 'entry_missing'
  | 'process_unavailable'
  | 'subscribe_aborted'
  | 'subscribe_failed'
  | 'subscribe_timeout'
  | 'supervisor_crash_fuse'
  | 'supervisor_disposed'

export class WatcherProcessFailure extends Error {
  constructor(
    message: string,
    readonly scope: WatcherProcessFailureScope,
    readonly code: WatcherProcessFailureCode,
    readonly physicalExit?: Promise<void>
  ) {
    super(message)
    this.name = 'WatcherProcessFailure'
  }
}

export function watcherHostFailure(
  message: string,
  code: WatcherProcessFailureCode
): WatcherProcessFailure {
  return new WatcherProcessFailure(message, 'supervisor', code)
}

export function isWatcherProcessFailure(error: unknown): error is WatcherProcessFailure {
  return error instanceof WatcherProcessFailure
}

/** The child is paused by its crash fuse; a later subscribe can succeed once the cooldown ends. */
export function isWatcherCrashFuseFailure(error: unknown): boolean {
  return (
    isWatcherProcessFailure(error) &&
    (error.code === 'supervisor_crash_fuse' || error.code === 'process_unavailable')
  )
}

// Sidecar and Parcel wordings of Linux's inotify watch limit (fs.inotify.max_user_watches).
const WATCH_LIMIT_MESSAGE = /\bENOSPC\b|No space left on device/

/** Linux ran out of inotify watches; a later subscribe can succeed once other watches are released. */
export function isWatcherWatchLimitFailure(error: unknown): boolean {
  return error instanceof Error && WATCH_LIMIT_MESSAGE.test(error.message)
}

/** The native subscribe crawl exceeded its timeout and the supervisor restarted the wedged child. */
export function isWatcherSubscribeTimeoutFailure(error: unknown): boolean {
  return isWatcherProcessFailure(error) && error.code === 'subscribe_timeout'
}
