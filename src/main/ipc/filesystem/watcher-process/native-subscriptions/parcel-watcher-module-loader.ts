import type * as ParcelWatcher from '@parcel/watcher'

/** Pin the native OS backend so @parcel/watcher never probes Watchman via popen() (leaks zombie sh + pipe fd). */
export function defaultParcelWatcherBackend(
  platform: NodeJS.Platform = process.platform
): ParcelWatcher.BackendType | undefined {
  if (platform === 'win32') {
    return 'windows'
  }
  if (platform === 'linux') {
    return 'inotify'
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

/** Native loading stays in the watcher child, across named and CommonJS exports. */
export async function loadParcelWatcher(): Promise<typeof ParcelWatcher> {
  const loaded = await import('@parcel/watcher')
  const watcher = typeof loaded.subscribe === 'function' ? loaded : loaded.default
  if (!watcher || typeof watcher.subscribe !== 'function') {
    throw new Error('parcel_watcher_module_invalid')
  }
  return watcher
}
