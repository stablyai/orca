import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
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

/**
 * For each of `filePaths`, where it points when it is a symlink lexically below `rootPath`: spelled under `rootPath` as the caller
 * gave it when inside, else its real path when that is a regular local file not directly in a filesystem root. Null otherwise.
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
      if (typeof filePath !== 'string' || !isAbsolute(filePath)) {
        return null
      }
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
        if (isDescendantOrEqualExact(realFile, resolvedRoot)) {
          return join(root, relative(resolvedRoot, realFile))
        }
        // Why: the caller watches the target's folder, so never a filesystem root, a share or WSL path, or a folder.
        const folder = dirname(realFile)
        if (folder === parse(folder).root || realFile.startsWith('\\\\')) {
          return null
        }
        return (await stat(windowsFsPath(realFile))).isFile() ? realFile : null
      } catch {
        // Why per file: a dangling or unreadable link keeps reloading on its own path without failing the batch.
        return null
      }
    })
  )
}
