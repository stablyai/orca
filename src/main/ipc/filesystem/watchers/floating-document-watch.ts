import type { WebContents } from 'electron'
import { basename, dirname, isAbsolute } from 'node:path'
import { MAX_FLOATING_DOCUMENTS } from '../../../../shared/file-watch/runtime-file-watch-limits'
import { isMarkdownDocumentName } from '../../../../shared/file-listing/markdown-document-paths'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../../../filesystem/directory-entry-watch'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { isLocalDocumentPath, localDocumentDirectory } from '../access/local-document-directory'
import { resolveUserNamedLocalPath } from '../access/local-file-access-resolution'
import { registerWatcherSenderCleanup } from './filesystem-watcher-listener-lifecycle'
import { watcherLifecycleState } from './filesystem-watcher-lifecycle-state'
import { isCurrentWatcherSender } from './filesystem-watcher-sender-lifetime'
import {
  changedWindowsDocuments,
  documentStamp,
  withDocumentWatchSlot,
  subscribeLocalDirectory
} from './floating-document-access'

function groupDocuments(paths: string[], store: RuntimeStore): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const path of new Set(paths.slice(0, MAX_FLOATING_DOCUMENTS))) {
    if (
      typeof path !== 'string' ||
      path.length > 32767 ||
      !isAbsolute(path) ||
      !isMarkdownDocumentName(path) ||
      !isLocalDocumentPath(path)
    ) {
      continue
    }
    try {
      const normalized = resolveUserNamedLocalPath(path, store)
      if (!isLocalDocumentPath(normalized)) {
        continue
      }
      const dir = dirname(normalized)
      const files = groups.get(dir) ?? []
      files.push(path)
      groups.set(dir, files)
    } catch {
      // Refused path spellings are permanent, unlike transient failures probing a file.
    }
  }
  return groups
}

function watchFolder(dir: string, files: string[], notify: (paths: string[]) => void): () => void {
  // A Windows directory watch pins that directory during ancestor moves, even for external Git.
  const stamps = process.platform === 'win32' ? new Map<string, string>() : undefined
  const abort = new AbortController()
  const { signal } = abort
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = 1000
  let active: DirectoryEntryWatch | undefined
  let activeKey: string | undefined
  let installing = false
  let retryNeeded = false
  function retry(): void {
    if (installing) {
      retryNeeded = true
      return
    }
    if (!signal.aborted && !timer) {
      timer = setTimeout(start, delay)
      timer.unref?.()
      delay = Math.min(delay * 2, 60000)
    }
  }

  async function install(): Promise<void> {
    const root = await localDocumentDirectory(dir)
    if (!root) {
      active?.close()
      active = undefined
      return
    }
    if (signal.aborted) {
      return
    }
    if (stamps) {
      const changed = await changedWindowsDocuments(dir, root, files, stamps, signal)
      if (changed.length && !signal.aborted) {
        notify(changed)
      }
      delay = changed.length ? 1000 : Math.min(delay, 4000)
      retry()
      return
    }
    const accepted: string[] = []
    for (const file of files) {
      if (signal.aborted) {
        return
      }
      try {
        if (await documentStamp(file)) {
          accepted.push(file)
        }
      } catch {
        retry()
      }
    }
    const key = JSON.stringify([root, accepted])
    if (signal.aborted || (active && activeKey === key)) {
      return
    }
    active?.close()
    active = undefined
    if (!accepted.length) {
      return
    }
    const fail = (): void => {
      if (active === watch && !signal.aborted) {
        active.close()
        active = undefined
        retry()
      }
    }
    const changed = (name: string | null): void => {
      if (active !== watch || signal.aborted) {
        return
      }
      const touched = name === null ? accepted : accepted.filter((path) => basename(path) === name)
      if (touched.length) {
        notify(touched)
      }
    }
    const watch = watchDirectoryEntries(
      root,
      accepted.map((file) => basename(file)),
      changed,
      fail,
      subscribeLocalDirectory
    )
    active = watch
    activeKey = key
    await watch.ready
    if (active === watch && !retryNeeded) {
      delay = 1000
    }
    // Cover edits between reading the tab and installing or restoring the native watch.
    changed(null)
  }

  function start(): void {
    timer = undefined
    installing = true
    retryNeeded = false
    void withDocumentWatchSlot(signal, install)
      .catch(retry)
      .finally(() => {
        installing = false
        if (retryNeeded) {
          retry()
        }
      })
  }
  start()
  return () => {
    abort.abort()
    clearTimeout(timer)
    active?.close()
  }
}

// Floating tabs have no registered root. Never subscribe recursively to a picked file's parent.
export function watchFloatingDocuments(
  sender: WebContents,
  paths: string[],
  store: RuntimeStore
): void {
  if (watcherLifecycleState.localWatchersClosed || !Array.isArray(paths)) {
    return
  }
  const lifetime = registerWatcherSenderCleanup(sender)
  if (!isCurrentWatcherSender(sender, lifetime)) {
    return
  }
  const bySender = watcherLifecycleState.floatingDocuments
  const watches = bySender.get(sender.id) ?? new Map<string, () => void>()
  const next = new Map<string, () => void>()
  for (const [dir, files] of groupDocuments(paths, store)) {
    const key = JSON.stringify(files.sort())
    const cancel =
      watches.get(key) ??
      watchFolder(dir, files, (touched) => {
        if (isCurrentWatcherSender(sender, lifetime)) {
          sender.send('fs:floatingDocumentsChanged', touched)
        }
      })
    next.set(key, cancel)
    watches.delete(key)
  }
  for (const close of watches.values()) {
    close()
  }
  if (next.size) {
    bySender.set(sender.id, next)
  } else {
    bySender.delete(sender.id)
  }
}
