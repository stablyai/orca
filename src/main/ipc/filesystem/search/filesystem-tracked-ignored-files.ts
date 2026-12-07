import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { throwIfFileListingCancelled } from '../../../../shared/file-listing/file-listing-cancellation'
import { iterateNulDelimitedFields } from '../../../../shared/git/commands/nul-delimited-fields'

const TRACKED_IGNORED_TIMEOUT_MS = 10_000
const STAT_BATCH_SIZE = 64

/**
 * Files git tracks that also match an ignore rule. ripgrep drops them with the ignored files, but
 * git (and the explorer's `git check-ignore`) treats a tracked file as not ignored. A non-git
 * folder or any git failure yields no extra files, so the ripgrep listing stays the answer.
 */
export async function listTrackedIgnoredFiles(
  rootPath: string,
  options: {
    include: (relPath: string) => boolean
    followSymlinks?: boolean
    wslDistro?: string
    signal?: AbortSignal
  }
): Promise<string[]> {
  let candidates: string[]
  try {
    const { stdout } = await gitExecFileAsync(
      ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard', '--', '.'],
      {
        cwd: rootPath,
        wslDistro: options.wslDistro,
        signal: options.signal,
        admissionTier: 'interactive',
        timeout: TRACKED_IGNORED_TIMEOUT_MS
      }
    )
    candidates = [...iterateNulDelimitedFields(stdout)].filter(
      (relPath) => relPath !== '' && options.include(relPath)
    )
  } catch {
    throwIfFileListingCancelled(options.signal)
    return []
  }
  // rg lists regular files only: skip tracked paths deleted from disk, gitlinks and (without follow) symlinks.
  const statPath = options.followSymlinks ? stat : lstat
  const files: string[] = []
  for (let start = 0; start < candidates.length; start += STAT_BATCH_SIZE) {
    throwIfFileListingCancelled(options.signal)
    const batch = candidates.slice(start, start + STAT_BATCH_SIZE)
    const isFile = await Promise.all(
      batch.map((relPath) =>
        statPath(join(rootPath, relPath)).then(
          (stats) => stats.isFile(),
          () => false
        )
      )
    )
    batch.forEach((relPath, index) => {
      if (isFile[index]) {
        files.push(relPath)
      }
    })
  }
  return files
}
