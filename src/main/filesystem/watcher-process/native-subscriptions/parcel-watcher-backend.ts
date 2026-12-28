import type * as ParcelWatcher from '@parcel/watcher'

/**
 * Pin the native OS backend on Windows and macOS so @parcel/watcher never probes Watchman via popen().
 * Linux stays unpinned so hosts with Watchman retain Watchman coverage if inotify watch limits exhaust.
 */
export function defaultParcelWatcherBackend(
  platform: NodeJS.Platform = process.platform
): ParcelWatcher.BackendType | undefined {
  if (platform === 'win32') {
    return 'windows'
  }
  if (platform === 'darwin') {
    return 'fs-events'
  }
  return undefined
}

export function withDefaultParcelWatcherBackend(
  opts?: ParcelWatcher.Options,
  platform: NodeJS.Platform = process.platform
): ParcelWatcher.Options {
  if (opts?.backend !== undefined) {
    return opts
  }
  const backend = defaultParcelWatcherBackend(platform)
  return backend ? { ...opts, backend } : (opts ?? {})
}
