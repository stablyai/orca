import { lstat, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import type { SymlinkedFileTarget } from '../../../shared/file-watch/file-watch-types'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isDescendantOrEqualExact } from './filesystem-path-containment'

/** The first or deepest component strictly below `rootPath` on the way to `targetPath` that is a symlink or junction, or null. */
export async function findSymlinkBelowRoot(
  rootPath: string,
  targetPath: string,
  which: 'first' | 'deepest'
): Promise<string | null> {
  const root = resolve(rootPath)
  const target = resolve(targetPath)
  if (root === target || !isDescendantOrEqualExact(target, root)) {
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

/** An in-root target in the caller's spelling, an outside marker, or null for a non-link or unresolved path. */
export async function resolveSymlinkedFilesBelowRoot(
  rootPath: string,
  filePaths: readonly string[]
): Promise<SymlinkedFileTarget[]> {
  const root = resolve(rootPath)
  // Why lazy and shared: a batch with no links never realpaths the root, and one with many does it once.
  let realRoot: Promise<string> | undefined
  return Promise.all(
    filePaths.map(async (filePath): Promise<SymlinkedFileTarget> => {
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
          : { outsideRoot: true }
      } catch {
        // Why per file: a dangling or unreadable link keeps reloading on its own path without failing the batch.
        return null
      }
    })
  )
}
