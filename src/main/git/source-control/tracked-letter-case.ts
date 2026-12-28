import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import { gitReportedPath } from './git-pathspec'
import { readStampedGitConfig } from './input-stamps/stamped-git-config'

// Git accepts every boolean spelling in config files; `--bool` only answers with true/false.
const CONFIG_TRUE_VALUES = new Set(['true', 'yes', 'on', '1'])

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
  const configured = config?.values.get('core.ignorecase')
  // Stamped config is null on WSL; ask Git directly so case-only renames resolve on every host.
  const ignoreCase =
    configured !== undefined
      ? CONFIG_TRUE_VALUES.has(configured.trim().toLowerCase())
      : await readRepoConfigBoolean(repoRoot, options)
  if (!ignoreCase) {
    return null
  }
  const gitPath = gitReportedPath(filePath, repoRoot, options)
  try {
    const list = (pathspec: string) =>
      gitExecFileAsync(
        ['ls-files', '-z', '--', pathspec],
        gitReadOptionsForWorktree(repoRoot, options)
      )
    let { stdout } = await list(`:(icase,literal)${gitPath}`)
    if (!stdout) {
      // Some Git builds skip `icase` when `literal` is also present; plain `icase` still matches.
      stdout = (await list(`:(icase)${gitPath}`)).stdout
    }
    const wanted = gitPath.normalize('NFC').toLowerCase()
    const spellings = new Set(
      stdout.split('\0').filter((path) => path.normalize('NFC').toLowerCase() === wanted)
    )
    const [spelling] = spellings
    return spellings.size === 1 && spelling !== gitPath ? spelling : null
  } catch {
    return null
  }
}

async function readRepoConfigBoolean(
  repoRoot: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--bool', '--get', '--default=false', 'core.ignorecase'],
      gitReadOptionsForWorktree(repoRoot, options)
    )
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}
