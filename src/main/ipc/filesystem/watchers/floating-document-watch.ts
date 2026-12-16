import type { WebContents } from 'electron'
import { stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { watchDirectoryEntries } from '../../../filesystem/directory-entry-watch'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { isMarkdownDocumentName } from '../../../../shared/file-listing/markdown-document-paths'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isDeviceNamespacePath, isNetworkSharePath } from '../access/automatic-load-path-text'
import { resolveUserNamedLocalPath } from '../access/local-file-access-resolution'
import { registerWatcherSenderCleanup } from './filesystem-watcher-listener-lifecycle'
import { watcherLifecycleState } from './filesystem-watcher-lifecycle-state'
import { isCurrentWatcherSender } from './filesystem-watcher-sender-lifetime'

function isLocalDocument(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    isAbsolute(path) &&
    isMarkdownDocumentName(path) &&
    !isDeviceNamespacePath(path) &&
    !isNetworkSharePath(path) &&
    !isWslUncPath(path)
  )
}

// Floating tabs have no registered root. Never subscribe recursively to a picked file's parent.
export function watchFloatingDocuments(
  sender: WebContents,
  paths: string[],
  store: RuntimeStore
): void {
  if (watcherLifecycleState.localWatchersClosed) {
    return
  }
  const lifetime = registerWatcherSenderCleanup(sender)
  if (!isCurrentWatcherSender(sender, lifetime) || !Array.isArray(paths)) {
    return
  }
  const bySender = watcherLifecycleState.floatingDocuments
  const watches = bySender.get(sender.id) ?? new Map<string, () => void>()
  const groups = new Map<string, string[]>()
  for (const path of new Set(paths.filter(isLocalDocument).sort())) {
    const dir = dirname(path)
    const files = groups.get(dir) ?? []
    files.push(path)
    groups.set(dir, files)
  }
  const keep = new Set<string>()
  for (const [dir, files] of groups) {
    const key = JSON.stringify(files)
    keep.add(key)
    if (watches.has(key)) {
      continue
    }
    let close: (() => void) | undefined
    const cancel = (): void => close?.()
    watches.set(key, cancel)
    const current = (): boolean =>
      watches.get(key) === cancel && isCurrentWatcherSender(sender, lifetime)
    void mapWithConcurrency(files, 8, async (path) => {
      if (!current()) {
        return undefined
      }
      try {
        const document = resolveUserNamedLocalPath(path, store)
        return (await stat(document)).isFile() ? path : undefined
      } catch (error) {
        // A second tab can change the watch set while the first file is between delete and recreate.
        return isPathAbsentError(error) ? path : undefined
      }
    }).then((authorized) => {
      const accepted = authorized.filter((path): path is string => path !== undefined)
      if (!current() || !accepted.length) {
        return
      }
      const changed = (name: string | null): void => {
        if (!current()) {
          return
        }
        const touched =
          name === null ? accepted : accepted.filter((path) => basename(path) === name)
        if (touched.length) {
          sender.send('fs:floatingDocumentsChanged', touched)
        }
      }
      const watch = watchDirectoryEntries(
        dir,
        accepted.map((path) => basename(path)),
        changed,
        () => {
          if (current()) {
            watches.delete(key)
          }
        }
      )
      close = watch.close
      // An external write can land after the initial read and before the child starts watching.
      void watch.ready.then(() => changed(null))
    })
  }
  for (const [key, close] of watches) {
    if (!keep.has(key)) {
      watches.delete(key)
      close()
    }
  }
  if (watches.size) {
    bySender.set(sender.id, watches)
  } else {
    bySender.delete(sender.id)
  }
}
