import { constants as bufferConstants } from 'node:buffer'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'

export class CheckpointUnreadFileError extends Error {
  constructor(file: string) {
    super(`Git could not look at "${file}".`)
  }
}

// Every Git call runs with English output. A folder deleted during the scan holds nothing to miss.
const UNOPENED_FOLDER = /could not open directory '(.*)': (?!No such file or directory)/i

/**
 * Git skips what it can't look at, as in a folder without access, warns on stderr and still exits 0.
 * Throws if that happened; `stderr` with anything else in it only costs the extra look.
 */
export async function assertGitReadEveryFile(input: {
  target: CheckpointGitTarget
  env: NodeJS.ProcessEnv
  gitArgs: readonly string[]
  stderr: string
}): Promise<void> {
  if (!input.stderr.trim()) {
    return
  }
  const folder = UNOPENED_FOLDER.exec(input.stderr)?.[1]
  if (folder !== undefined) {
    throw new CheckpointUnreadFileError(folder)
  }
  const list = async (args: readonly string[]): Promise<string[]> => {
    const listed = await runCheckpointGit(
      input.target,
      [...input.gitArgs, ...args, '-z', '--', '.'],
      { env: input.env, maxBuffer: bufferConstants.MAX_STRING_LENGTH }
    )
    return listed.stdout.split('\0').filter((file) => file.length > 0)
  }
  // `ls-files` counts files it can't look at as deleted; `diff-files` does not.
  const missing = await list(['ls-files', '--deleted', '--full-name'])
  if (missing.length === 0) {
    return
  }
  const deleted = new Set(
    await list(['-c', 'diff.relative=false', 'diff-files', '--name-only', '--diff-filter=D'])
  )
  const unread = missing.find((file) => !deleted.has(file))
  if (unread !== undefined) {
    throw new CheckpointUnreadFileError(unread)
  }
}
