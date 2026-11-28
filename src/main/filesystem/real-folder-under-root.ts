import { lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const folderSegmentsOf = (path: string): string[] =>
  dirname(path)
    .split(/[\\/]/)
    .filter((segment) => segment && segment !== '.')

/** Whether the folder itself and every intermediate folder on the way to `path` are still real
 *  directories, not symlinks — for a top-level `path` there are no segments, so the folder
 *  itself is lstat-checked directly. */
export async function isFolderPathReal(realCwd: string, path: string): Promise<boolean> {
  const self = await lstat(realCwd).catch(() => null)
  return (
    self?.isSymbolicLink() !== true &&
    (await realFolderUnderRoot(realCwd, realCwd, folderSegmentsOf(path))) !== 'other'
  )
}

/** Throws when a write or removal of `path` under `realCwd` would land outside the folder.
 *  Check up front and again right before each publish, since a folder can be swapped for a
 *  symlink meanwhile (Node has no compare-and-swap). */
export async function assertFolderPathReal(realCwd: string, path: string): Promise<void> {
  if (!(await isFolderPathReal(realCwd, path))) {
    throw new Error(`folder context path left the folder: ${path}`)
  }
}

/** `segments` under `root`: a real folder there (no link on the way), missing with nothing on the
 *  way a link, or anything else. `realRoot` is `root` with its own links resolved. */
export async function realFolderUnderRoot(
  root: string,
  realRoot: string,
  segments: readonly string[]
): Promise<'real' | 'missing' | 'other'> {
  for (let depth = 1; depth <= segments.length; depth += 1) {
    const path = join(root, ...segments.slice(0, depth))
    const entry = await lstat(path).catch(() => null)
    if (!entry) {
      return 'missing'
    }
    const expected = join(realRoot, ...segments.slice(0, depth))
    if (!entry.isDirectory() || (await realpath(path)) !== expected) {
      return 'other'
    }
  }
  return 'real'
}
