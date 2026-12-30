import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import { gitReportedPath } from './git-pathspec'
import { readStampedGitConfig } from './input-stamps/stamped-git-config'
import { isGitConfigTrue } from './status/status-untracked-directories'

/**
 * How the index spells a file it lists only under another letter case, else null. Where file names
 * ignore case, Git keeps the first tracked spelling and finds the file's blobs by that one alone.
 * macOS Git also lists an accent or Hangul name composed when the disk holds it decomposed.
 */
export async function readTrackedLetterCase(
  repoRoot: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const config = await readStampedGitConfig(repoRoot, options)
  if (!isGitConfigTrue(config?.values.get('core.ignorecase'))) {
    return null
  }
  const gitPath = gitReportedPath(filePath, repoRoot, options)
  try {
    const { stdout } = await gitExecFileAsync(
      ['ls-files', '-z', '--', `:(icase,literal)${gitPath}`],
      gitReadOptionsForWorktree(repoRoot, options)
    )
    // The pathspec also matches files inside a folder of that name, whose paths are longer.
    const { length } = gitPath.normalize('NFC')
    const spellings = new Set(
      stdout.split('\0').filter((path) => path.normalize('NFC').length === length)
    )
    const [spelling] = spellings
    return spellings.size === 1 && spelling !== gitPath ? spelling : null
  } catch {
    return null
  }
}
