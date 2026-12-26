import { realpath } from 'node:fs/promises'
import { dirname, sep } from 'node:path'

/**
 * Refuse a read whose parent directory resolves outside the worktree: the leaf `lstat` below keeps a
 * symlink's own text, but a symlinked ancestor (`escape/secret.txt`) would otherwise read outside.
 * A missing parent is left to `lstat`, which reports the file as deleted.
 */
export async function assertCanonicalParentWithin(filePath: string, root: string): Promise<void> {
  let realParent: string
  let realRoot: string
  try {
    ;[realParent, realRoot] = await Promise.all([realpath(dirname(filePath)), realpath(root)])
  } catch {
    return
  }
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  if (realParent !== realRoot && !realParent.startsWith(prefix)) {
    throw new Error('path leaves the workspace')
  }
}
