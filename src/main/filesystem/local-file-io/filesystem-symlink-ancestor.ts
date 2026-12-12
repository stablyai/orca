import { lstat, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isDescendantOrEqualExact } from './filesystem-path-containment'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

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

/**
 * Where `filePath`, a symlink lexically below `rootPath`, points, spelled under `rootPath` as the caller gave it.
 * Null when it isn't a link, its target is missing, or the target lies outside the root.
 */
export async function resolveSymlinkedFileBelowRoot(
  rootPath: string,
  filePath: string
): Promise<string | null> {
  const root = resolve(rootPath)
  const file = resolve(filePath)
  if (!isDescendantOrEqualExact(file, root)) {
    return null
  }
  try {
    if (!(await lstat(windowsFsPath(file))).isSymbolicLink()) {
      return null
    }
    const [realRoot, realFile] = await Promise.all([
      realpath(windowsFsPath(root)),
      realpath(windowsFsPath(file))
    ])
    // Why the root's spelling: its watch reports events as the root was requested, not as realpath spells it.
    return isDescendantOrEqualExact(realFile, realRoot)
      ? join(root, relative(realRoot, realFile))
      : null
  } catch (error) {
    // Why: a link whose target is gone has nothing to watch; other failures stay visible to the caller.
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}
