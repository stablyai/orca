import { stat } from 'node:fs/promises'
import path from 'node:path'

type Git = (args: string[]) => Promise<string>

/**
 * Whether the checkout can hold edits `git diff` does not show: an assume-unchanged file, a skip-worktree
 * file that is on disk, or a submodule with a moved commit or changed content that config hides.
 * Sparse-checkout files absent from disk and uninitialised submodules do not count.
 */
export async function hidesLiveEdits(cwd: string, git: Git, canStat: boolean): Promise<boolean> {
  const skipped: string[] = []
  const submodules: string[] = []
  // `-s -v` lines: "<tag> <mode> <oid> <stage>\t<path>".
  for (const entry of (await git(['ls-files', '-s', '-v', '-z'])).split('\0')) {
    const tab = entry.indexOf('\t')
    if (tab === -1) {
      continue
    }
    const tag = entry[0]
    const file = entry.slice(tab + 1)
    if (tag === 'S' || tag === 's') {
      skipped.push(file)
    } else if (tag !== tag.toUpperCase()) {
      return true
    }
    if (entry.slice(2, 8) === '160000') {
      submodules.push(file)
    }
  }
  if (await changedSubmodule(git, submodules)) {
    return true
  }
  // Without a path this side can check, a skipped file may be on disk.
  return skipped.length > 0 && (!canStat || anyOnDisk(cwd, skipped))
}

// The flag overrides diff.ignoreSubmodules and submodule ignore settings; -uno still reports untracked content inside.
async function changedSubmodule(git: Git, submodules: string[]): Promise<boolean> {
  if (submodules.length === 0) {
    return false
  }
  const status = await git([
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '-z',
    '-uno',
    '--ignore-submodules=none',
    '--',
    ...submodules.map((file) => `:(literal)${file}`)
  ])
  // Changed entries carry "S<commit><modified><untracked>"; any letter there is a change.
  return status.split('\0').some((entry) => /^[12] \S\S S(?!\.\.\.)/.test(entry))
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
