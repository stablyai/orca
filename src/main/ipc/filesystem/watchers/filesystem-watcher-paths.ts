import * as path from 'node:path'
import {
  isPathInsideOrEqual,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { isSafeLocalDocumentPathText } from '../../../../shared/file-access/windows-path-access'
import type {
  FsChangeEvent,
  FsChangedPayload
} from '../../../../shared/file-watch/filesystem-change-event'
import { isFilesystemDriveRoot } from '../../../../shared/file-watch/filesystem-drive-root'
import { WATCHER_IGNORE_DIRS } from '../../../../shared/file-watch/watcher-ignore-dirs'
import { buildParcelWatcherIgnoreOptions } from './filesystem-watcher-ignore'
import {
  isWindowsReservedDeviceName,
  usesWindowsPaths
} from '../../../filesystem/windows-entry-name'
import { isWslPath } from '../../../wsl/filesystem/unc-path-access'
import { isDeviceNamespacePath, isNetworkSharePath } from '../access/automatic-load-path-text'

const DOC_KEY_PREFIX = '["doc",'
const docPathByEntry = new WeakMap<object, string>()
const pathApiFor = (p: string) => (isWindowsAbsolutePathLike(p) ? path.win32 : path.posix)

function normalizeWatcherRootPath(rootPath: string): string {
  let resolved = pathApiFor(rootPath).resolve(rootPath)
  // Normalize drive casing so watcher events match stored renderer paths.
  if (/^[a-zA-Z]:/.test(resolved)) {
    resolved = resolved.charAt(0).toUpperCase() + resolved.slice(1)
  }
  return resolved
}

export function rememberDocumentWatcherEntryPath(entry: object, doc?: string): void {
  if (doc !== undefined) {
    docPathByEntry.set(entry, doc)
  }
}
export const getDocumentWatcherEntryPath = (entry?: object) =>
  entry ? docPathByEntry.get(entry) : undefined
export const isDocumentWatcherKey = (key: string) => key.startsWith(DOC_KEY_PREFIX)

/** Reject unsafe raw and resolved document paths before any filesystem I/O. */
export function isSafeLocalDocumentWatchPath(rawPath: string): boolean {
  if (typeof rawPath !== 'string' || !rawPath) {
    return false
  }
  const flavor = usesWindowsPaths() ? 'windows' : 'posix'
  const resolved = normalizeWatcherRootPath(rawPath)
  const bad = (p: string) =>
    !isSafeLocalDocumentPathText(p, flavor) ||
    isDeviceNamespacePath(p) ||
    isNetworkSharePath(p) ||
    isWindowsReservedDeviceName(p) ||
    isWslPath(p) ||
    isFilesystemDriveRoot(p)
  if (bad(rawPath) || bad(resolved)) {
    return false
  }
  const api = pathApiFor(resolved)
  const base = api.basename(resolved)
  return base.length > 0 && base !== '.' && base !== '..' && api.dirname(resolved) !== resolved
}

export function getLocalWatcherRoot(rootPath: string, documentPath?: string) {
  if (documentPath !== undefined) {
    const doc = normalizeWatcherRootPath(documentPath)
    const api = pathApiFor(doc)
    return {
      key: JSON.stringify(['doc', normalizeRuntimePathForComparison(doc)]),
      path: api.dirname(doc),
      documentPath: doc,
      documentBasename: api.basename(doc)
    }
  }
  const normalizedPath = normalizeWatcherRootPath(rootPath)
  return {
    // Case-insensitive Windows/UNC keys must match Git's alternate spellings during cleanup.
    key: normalizeRuntimePathForComparison(normalizedPath),
    path: normalizedPath
  }
}

const docScope = (doc: string) => ({
  worktreePath: pathApiFor(doc).dirname(doc),
  documentPath: doc
})

export const getLocalWatcherPayloadScope = (
  rootKey: string,
  storedPath: string
): { worktreePath: string; documentPath?: string } =>
  isDocumentWatcherKey(rootKey) ? docScope(storedPath) : { worktreePath: storedPath }

export const localWatchPayload = (
  scope: { worktreePath: string; documentPath?: string },
  events?: FsChangeEvent[],
  extra?: Pick<FsChangedPayload, 'resync' | 'watchStillDown'>
): FsChangedPayload => ({
  ...scope,
  events: events ?? [{ kind: 'overflow', absolutePath: scope.documentPath ?? scope.worktreePath }],
  ...extra
})

export const watchedRootPayload = (root: { rootPath: string }, events?: FsChangeEvent[]) => {
  const doc = getDocumentWatcherEntryPath(root)
  return localWatchPayload(doc ? docScope(doc) : { worktreePath: root.rootPath }, events)
}

export const buildLocalWatcherSubscribeOptions = (document?: { basename: string }) => ({
  ...(document
    ? { mode: 'shallow' as const, include: [document.basename] }
    : buildParcelWatcherIgnoreOptions(WATCHER_IGNORE_DIRS)),
  ...(process.platform === 'win32' ? { backend: 'windows' as const } : {})
})

export function isDocumentWatcherKeyUnderTree(rootKey: string, treePath: string): boolean {
  if (!isDocumentWatcherKey(rootKey)) {
    return false
  }
  try {
    const [, doc] = JSON.parse(rootKey) as [unknown, unknown]
    const slash = typeof doc === 'string' ? doc.lastIndexOf('/') : -1
    if (typeof doc !== 'string' || slash === -1) {
      return false
    }
    const prefix = doc.slice(0, slash)
    return isPathInsideOrEqual(
      treePath,
      slash === 0 ? '/' : /^[a-z]:$/i.test(prefix) ? `${prefix}/` : prefix
    )
  } catch {
    return false
  }
}

export function collectLocalTreeKeys(
  worktreePath: string,
  ...maps: ReadonlyMap<string, unknown>[]
): string[] {
  const keys = new Set([getLocalWatcherRoot(worktreePath).key])
  for (const map of maps) {
    for (const key of map.keys()) {
      if (isDocumentWatcherKeyUnderTree(key, worktreePath)) {
        keys.add(key)
      }
    }
  }
  return [...keys]
}

export function normalizeWatcherEventPath(eventPath: string): string {
  let resolved = path.resolve(eventPath)
  if (/^[a-zA-Z]:/.test(resolved)) {
    resolved = resolved.charAt(0).toUpperCase() + resolved.slice(1)
  }
  return resolved
}

export { isFilesystemDriveRoot } from '../../../../shared/file-watch/filesystem-drive-root'
