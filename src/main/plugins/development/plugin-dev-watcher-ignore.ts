import { basename, isAbsolute, relative, sep } from 'node:path'
import {
  buildParcelWatcherIgnoreOptions,
  type ParcelWatcherIgnoreOptions
} from '../../filesystem/watcher-process/filesystem-watcher-ignore'
import { DEV_FOLDER_SKIPPED_DIRECTORIES } from '../artifacts/plugin-content-hash'

// Why these: the dev tree hash and plugin serving never read them, so their churn is not an edit.
const IGNORED_DEV_DIRECTORIES: readonly string[] = [...DEV_FOLDER_SKIPPED_DIRECTORIES]
const OS_JUNK_FILE_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])

/** Native-side exclusions for a dev root's recursive subscription, at any depth. */
export function pluginDevWatchIgnoreOptions(): ParcelWatcherIgnoreOptions {
  return buildParcelWatcherIgnoreOptions(IGNORED_DEV_DIRECTORIES)
}

/** The names from `root` down to `path`; none for the root itself or a path outside it. */
export function pluginDevPathSegments(root: string, path: string): string[] {
  const fromRoot = relative(root, path)
  const segments = fromRoot ? fromRoot.split(sep) : []
  return segments[0] === '..' || isAbsolute(fromRoot) ? [] : segments
}

export function isIgnoredPluginDevPath(root: string, path: string): boolean {
  return (
    OS_JUNK_FILE_NAMES.has(basename(path)) ||
    pluginDevPathSegments(root, path).some((segment) => IGNORED_DEV_DIRECTORIES.includes(segment))
  )
}
