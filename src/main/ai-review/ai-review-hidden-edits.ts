import { stat } from 'node:fs/promises'
import path from 'node:path'

type Git = (args: string[]) => Promise<string>

/**
 * Whether the checkout can hold edits `git diff` does not show: an assume-unchanged file, a skip-worktree
 * file that is on disk, or any checked-out submodule (its folder holds a .git entry), since config and
 * index flags inside it can hide its changes. Absent sparse files and uninitialised submodules do not count.
 */
export async function hidesLiveEdits(cwd: string, git: Git, canStat: boolean): Promise<boolean> {
  const onDiskOrUnknown: string[] = []
  // `-s -v` lines: "<tag> <mode> <oid> <stage>\t<path>".
  for (const entry of (await git(['ls-files', '-s', '-v', '-z'])).split('\0')) {
    const tab = entry.indexOf('\t')
    if (tab === -1) {
      continue
    }
    const tag = entry[0]
    const file = entry.slice(tab + 1)
    if (entry.slice(2, 8) === '160000') {
      onDiskOrUnknown.push(`${file}/.git`)
    } else if (tag === 'S' || tag === 's') {
      onDiskOrUnknown.push(file)
    } else if (tag !== tag.toUpperCase()) {
      return true
    }
  }
  // Without a path this side can check, any of them may be on disk.
  return onDiskOrUnknown.length > 0 && (!canStat || anyOnDisk(cwd, onDiskOrUnknown))
}

// A missing folder answers for every skipped file under it, so a sparse checkout costs one stat per folder.
async function anyOnDisk(cwd: string, files: string[]): Promise<boolean> {
  const exists = new Map<string, Promise<boolean>>()
  const onDisk = (relative: string): Promise<boolean> => {
    let known = exists.get(relative)
    if (!known) {
      const parent = path.posix.dirname(relative)
      known = (parent === '.' ? Promise.resolve(true) : onDisk(parent)).then((parentExists) =>
        parentExists
          ? stat(path.join(cwd, relative)).then(
              () => true,
              // Only a clear "not there" proves absence; any other error may hide a file.
              (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR'
            )
          : false
      )
      exists.set(relative, known)
    }
    return known
  }
  for (const file of files) {
    if (await onDisk(file)) {
      return true
    }
  }
  return false
}
