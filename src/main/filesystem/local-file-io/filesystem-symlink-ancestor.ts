import { lstat, opendir, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isDescendantOrEqualExact } from './filesystem-path-containment'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { WATCHER_IGNORE_DIRS } from '#shared/file-watch/watcher-ignore-dirs'
import { setBoundedMapEntry } from '../../runtime/repositories/remote-fetch-cache'

const LINKED_FOLDER_WATCH_MAX_ENTRIES = 20_000
const LINKED_FOLDER_WATCH_MAX_SCAN_MS = 2_000
// Why one: a checkout can repoint many links at once, and each scan reads up to the entry limit.
const linkedFolderScanSlot = new PrioritySemaphore(1)
const LINKED_FOLDER_ANSWERS_MAX = 1_000
const lastAnswerByLink = new Map<string, { target: string; small: boolean }>()
// Folders a watch cannot read either, so they leave a scan complete.
const UNWATCHABLE_FOLDER_CODES = new Set(['EACCES', 'EPERM', 'ENOENT'])

/**
 * Whether a recursive watch on the linked folder at `linkPath` starts quickly. All local watches share one child process,
 * and on Linux a watch reads its whole tree and adds a watch per folder, so a huge or slow link target would hold up every workspace.
 * With `onlyIfRepointed`, a link that still leads to the folder last scanned keeps that answer.
 */
export async function canWatchLinkedFolder(
  rootPath: string,
  linkPath: string,
  onlyIfRepointed = false
): Promise<boolean> {
  const link = resolve(linkPath)
  if (!isDescendantOrEqualExact(link, resolve(rootPath))) {
    return false
  }
  // Why: macOS and Windows watches read no tree, and listing a home folder here could raise macOS privacy prompts.
  if (process.platform !== 'linux') {
    return true
  }
  const release = await linkedFolderScanSlot.acquire(0)
  try {
    // Why a timeout too: a read stuck on a dead mount never reaches the scan's own deadline.
    return await withTimeout(
      isSmallLinkTarget(link, onlyIfRepointed),
      LINKED_FOLDER_WATCH_MAX_SCAN_MS,
      false
    )
  } finally {
    release()
  }
}

async function isSmallLinkTarget(link: string, onlyIfRepointed: boolean): Promise<boolean> {
  const target = await realpath(link).catch(() => null)
  if (target === null) {
    lastAnswerByLink.delete(link)
    return (await scanFolderSize(link)).small
  }
  const last = lastAnswerByLink.get(link)
  if (onlyIfRepointed && last?.target === target) {
    return last.small
  }
  // Why the target: a link repointed during the scan must not store the new folder's size under the old one.
  const { small, complete } = await scanFolderSize(target)
  if (complete) {
    setBoundedMapEntry(lastAnswerByLink, link, { target, small }, LINKED_FOLDER_ANSWERS_MAX)
  } else {
    lastAnswerByLink.delete(link)
  }
  return small
}

/** `complete` is false when a slow disk or a passing read error decided the answer, so a later scan may differ. */
async function scanFolderSize(rootFolder: string): Promise<{ small: boolean; complete: boolean }> {
  const deadline = performance.now() + LINKED_FOLDER_WATCH_MAX_SCAN_MS
  let entries = 0
  let complete = true
  const folders = [rootFolder]
  for (const folder of folders) {
    if (performance.now() > deadline) {
      return { small: false, complete: false }
    }
    try {
      // Why opendir: the limits must also bound the read of one huge flat folder.
      for await (const child of await opendir(windowsFsPath(folder), { bufferSize: 256 })) {
        entries += 1
        if (entries > LINKED_FOLDER_WATCH_MAX_ENTRIES) {
          return { small: false, complete: true }
        }
        if (performance.now() > deadline) {
          return { small: false, complete: false }
        }
        if (child.isDirectory() && !WATCHER_IGNORE_DIRS.includes(child.name)) {
          folders.push(join(folder, child.name))
        }
      }
    } catch (error) {
      // An unreadable folder adds nothing to the scan.
      complete &&= UNWATCHABLE_FOLDER_CODES.has(errnoCodeOrUnknown(error))
    }
  }
  const inTime = performance.now() <= deadline
  return { small: inTime, complete: complete && inTime }
}

/** The first or deepest component strictly below `rootPath` on the way to `targetPath` that is a symlink or junction, or null. */
export async function findSymlinkBelowRoot(
  rootPath: string,
  targetPath: string,
  which: 'first' | 'deepest'
): Promise<string | null> {
  const root = resolve(rootPath)
  const target = resolve(targetPath)
  if (relative(root, target) === '' || !isDescendantOrEqualExact(target, root)) {
    return null
  }
  let current = root
  let found: string | null = null
  for (const segment of relative(root, target).split(sep)) {
    current = join(current, segment)
    // Why lstat, not realpath: realpath also folds letter case, which would flag ordinary folders.
    if ((await lstat(windowsFsPath(current))).isSymbolicLink()) {
      found = current
      if (which === 'first') {
        return found
      }
    }
  }
  return found
}

/**
 * For each of `filePaths`, where it points when it is a symlink lexically below `rootPath`, spelled under `rootPath` as the caller gave it.
 * Null when it isn't a link, can't be resolved, or its target lies outside the root.
 */
export async function resolveSymlinkedFilesBelowRoot(
  rootPath: string,
  filePaths: readonly string[]
): Promise<(string | null)[]> {
  const root = resolve(rootPath)
  // Why lazy and shared: a batch with no links never realpaths the root, and one with many does it once.
  let realRoot: Promise<string> | undefined
  return Promise.all(
    filePaths.map(async (filePath) => {
      const file = resolve(filePath)
      if (!isDescendantOrEqualExact(file, root)) {
        return null
      }
      try {
        if (!(await lstat(windowsFsPath(file))).isSymbolicLink()) {
          return null
        }
        realRoot ??= realpath(windowsFsPath(root))
        const [resolvedRoot, realFile] = await Promise.all([
          realRoot,
          realpath(windowsFsPath(file))
        ])
        // Why the root's spelling: its watch reports events as the root was requested, not as realpath spells it.
        return isDescendantOrEqualExact(realFile, resolvedRoot)
          ? join(root, relative(resolvedRoot, realFile))
          : null
      } catch {
        // Why per file: a dangling or unreadable link keeps reloading on its own path without failing the batch.
        return null
      }
    })
  )
}
