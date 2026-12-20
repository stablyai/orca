import { stat } from 'node:fs/promises'
import path from 'node:path'

// `git diff` shows only "-dirty" for a submodule, whatever changed inside it.
const DIRTY_SUBMODULE =
  /^\+Subproject commit [0-9a-f]+-dirty$|^Submodule .* contains (?:modified|untracked) content$/m

/**
 * Whether the checkout can hold edits `git diff` does not show: a dirty submodule, an assume-unchanged
 * file, or a skip-worktree file that is on disk. Sparse-checkout files absent from disk do not count.
 */
export async function hidesLiveEdits(
  cwd: string,
  patch: string,
  listIndex: () => Promise<string>
): Promise<boolean> {
  if (DIRTY_SUBMODULE.test(patch)) {
    return true
  }
  const skipped: string[] = []
  for (const entry of (await listIndex()).split('\0')) {
    const tag = entry[0]
    if (tag === 'S' || tag === 's') {
      skipped.push(entry.slice(2))
    } else if (tag && tag !== tag.toUpperCase()) {
      return true
    }
  }
  // A missing folder answers for every skipped file under it, so a sparse checkout costs one stat per folder.
  const exists = new Map<string, Promise<boolean>>()
  const onDisk = (relative: string): Promise<boolean> => {
    let known = exists.get(relative)
    if (!known) {
      const parent = path.posix.dirname(relative)
      known = (parent === '.' ? Promise.resolve(true) : onDisk(parent)).then((parentExists) =>
        parentExists
          ? stat(path.join(cwd, relative)).then(
              () => true,
              () => false
            )
          : false
      )
      exists.set(relative, known)
    }
    return known
  }
  for (const file of skipped) {
    if (await onDisk(file)) {
      return true
    }
  }
  return false
}
