import { constants as bufferConstants } from 'node:buffer'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'

export class CheckpointUnreadFileError extends Error {
  constructor(file: string) {
    super(`Git could not look at "${file}".`)
  }
}

// Every Git call runs with English output.
const UNOPENED_FOLDER = /^warning: could not open directory '(.+\/)': (.+)$/

/** The folders, relative to the top level, that Git says it could not open. Throws if a name is unclear. */
export function parseUnopenedFolders(
  target: CheckpointGitTarget,
  stderr: string
): { folders: Set<string>; otherOutput: boolean; windowsGit: boolean } {
  const windowsGit =
    process.platform === 'win32' && !checkpointWslDistro(target.cwd, target.wslDistro)
  const folders = new Set<string>()
  let otherOutput = false
  for (const line of stderr.split(/\r?\n/)) {
    if (!/could not open directory/i.test(line)) {
      otherOutput ||= line.trim() !== ''
      continue
    }
    const [, folder, reason] = UNOPENED_FOLDER.exec(line) ?? []
    // Git prints "?" for a control character, and U+FFFD stands for a byte the path has lost.
    if (!folder || /[?\uFFFD]/.test(folder)) {
      throw new CheckpointUnreadFileError(folder ?? line)
    }
    // Git for Windows also says this about a folder without access.
    if (windowsGit || reason !== 'No such file or directory') {
      folders.add(folder)
    }
  }
  return { folders, otherOutput, windowsGit }
}

/** `folders` relative to `cwdPrefix`; an empty one stands for everything below it. */
export function foldersBelow(cwdPrefix: string, folders: Iterable<string>): string[] {
  return [...folders].flatMap((folder) => {
    if (cwdPrefix.startsWith(folder)) {
      return ['']
    }
    return folder.startsWith(cwdPrefix) ? [folder.slice(cwdPrefix.length)] : []
  })
}

/**
 * Git skips what it can't look at, as in a folder without access, warns on stderr and still exits 0.
 * Returns the folders it could not open, relative to the top level. Throws if one holds a tracked
 * file, or if Git skipped another one: a checkpoint would have the wrong content for it.
 */
export async function listUnopenedFolders(input: {
  target: CheckpointGitTarget
  env: NodeJS.ProcessEnv
  gitArgs: readonly string[]
  stderr: string
  /** `env` has the index that `git add` just wrote. */
  added?: boolean
}): Promise<string[]> {
  const { folders, otherOutput, windowsGit } = parseUnopenedFolders(input.target, input.stderr)
  if (!otherOutput && folders.size === 0) {
    return []
  }
  const inFolders = [...folders].map((folder) => `:(top,literal)${folder}`)
  const list = async (args: readonly string[], pathspecs: readonly string[]) => {
    const listed = await runCheckpointGit(
      input.target,
      [...input.gitArgs, '-c', 'diff.relative=false', ...args, '-z', '--', ...pathspecs],
      { env: input.env, maxBuffer: bufferConstants.MAX_STRING_LENGTH }
    )
    return listed.stdout.split('\0').filter((file) => file.length > 0)
  }
  // Git for Windows stages a file as deleted when it could not open the folder.
  if (windowsGit && input.added && folders.size > 0) {
    const args = ['diff-index', '--cached', '--name-only', '--diff-filter=D', 'HEAD']
    const [file] = await list(args, inFolders)
    if (file !== undefined) {
      throw new CheckpointUnreadFileError(file)
    }
  }
  const searched = otherOutput ? ['.', ...inFolders] : inFolders
  // `ls-files` counts files it can't look at as deleted; `diff-files` does not.
  const missing = await list(['ls-files', '--deleted', '--full-name'], searched)
  if (missing.length > 0) {
    const args = ['diff-files', '--name-only', '--diff-filter=D']
    const deleted = new Set(await list(args, searched))
    const unread = missing.find((file) => !deleted.has(file))
    if (unread !== undefined) {
      throw new CheckpointUnreadFileError(unread)
    }
  }
  return [...folders]
}
