import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS } from '../../../../shared/file-watch/runtime-file-watch-limits'
import { WATCHER_IGNORE_DIRS } from '../../../../shared/file-watch/watcher-ignore-dirs'

const LINUX_HOME_APP_DATA = [
  '.local/share/Trash',
  '.local/share/containers',
  '.local/share/Steam',
  '.var/app'
]

// FSEvents rejects all exclusions above eight paths; regex filtering covers the remaining names at every depth.
export const MACOS_FSEVENTS_EXCLUSION_PATH_LIMIT = 8

export type ParcelWatcherIgnoreOptions = {
  ignore?: string[]
  // Parcel forwards this native option despite omitting it from TS declarations (parcel-bundler/watcher#244).
  ignoreGlobs?: string[]
}

function escapeRegex(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
}

function buildNestedDirectoryRegex(ignoreDirs: readonly string[]): string {
  const alternatives = ignoreDirs.map(escapeRegex).join('|')
  if (process.platform === 'win32') {
    return `^(?:[^\\\\/]+[\\\\/])*(?:${alternatives})(?:[\\\\/][\\s\\S]*)?$`
  }
  // Backslash is a valid POSIX filename character.
  return `^(?:[^/]+/)*(?:${alternatives})(?:/[\\s\\S]*)?$`
}

export function buildParcelWatcherIgnoreOptions(
  ignoreDirs: readonly string[]
): ParcelWatcherIgnoreOptions {
  if (ignoreDirs.length === 0) {
    return {}
  }
  if (process.platform !== 'darwin') {
    // Parcel 2.5.6 leading-** globs cause pathological std::regex lookaheads; one component regex avoids that cost.
    return { ignoreGlobs: [buildNestedDirectoryRegex(ignoreDirs)] }
  }
  const daemonExcludedDirs = ignoreDirs.slice(0, MACOS_FSEVENTS_EXCLUSION_PATH_LIMIT)
  return {
    ignore: [...daemonExcludedDirs],
    // Plain exclusions cover only the root; regex also prunes nested generated directories.
    ignoreGlobs: [buildNestedDirectoryRegex(ignoreDirs)]
  }
}
export function getLocalWatcherOptions(rootPath: string) {
  // inotify crawls and registers each directory. App data is excluded only for the home view.
  const linuxHome = process.platform === 'linux' && rootPath === resolve(homedir())
  return {
    nativeOptions: {
      ...buildParcelWatcherIgnoreOptions(WATCHER_IGNORE_DIRS),
      ...(linuxHome ? { ignore: LINUX_HOME_APP_DATA } : {}),
      // Pin Windows backend to avoid Parcel's noisy Watchman probe.
      ...(process.platform === 'win32' ? { backend: 'windows' as const } : {})
    },
    subscribeTimeoutMs: linuxHome ? RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS : undefined
  }
}
