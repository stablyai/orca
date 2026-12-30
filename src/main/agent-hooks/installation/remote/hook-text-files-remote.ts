import { randomUUID } from 'node:crypto'
import type { SFTPWrapper } from 'ssh2'
import {
  DEFAULT_REMOTE_CONFIG_MODE,
  readFile,
  writeFile,
  getRemoteFileModeOrDefault,
  publishNewFileExclusive,
  rename,
  renamePlain,
  unlink,
  chmod,
  hasSameOwner,
  readdir,
  mkdirpRemote,
  dirnamePosix,
  isCreateConflictError,
  isNoEntryError,
  isSymlink,
  isWriteRefusedError,
  realpath,
  stat
} from './hook-sftp-operations'

export async function readTextFileRemote(
  sftp: SFTPWrapper,
  remotePath: string
): Promise<string | null> {
  try {
    return await readFile(sftp, remotePath)
  } catch (err) {
    if (isNoEntryError(err)) {
      return null
    }
    throw err
  }
}

/** Null means the directory is missing; propagate other I/O failures. */
export async function listRemoteDirectory(
  sftp: SFTPWrapper,
  remotePath: string
): Promise<string[] | null> {
  try {
    return (await readdir(sftp, remotePath)).map((entry) => entry.filename)
  } catch (err) {
    if (isNoEntryError(err)) {
      return null
    }
    throw err
  }
}

/**
 * The file a write must land in: a linked config's target, so a dotfiles link survives the write.
 * Targets outside home may be shared with Windows or another host, whose hooks this write would strip.
 */
async function resolveLinkedFileRemote(sftp: SFTPWrapper, remotePath: string): Promise<string> {
  if (!(await isSymlink(sftp, remotePath))) {
    return remotePath
  }
  try {
    await stat(sftp, remotePath)
  } catch (err) {
    if (isNoEntryError(err)) {
      throw new Error(`${remotePath} is a link that does not lead to a file`)
    }
    throw err
  }
  // SFTP resolves relative paths from the user's home.
  const [target, home] = await Promise.all([realpath(sftp, remotePath), realpath(sftp, '.')])
  return target.startsWith(`${home}/`) ? target : remotePath
}

/** A linked target this user cannot replace without harm; the link itself still can be. */
class LinkedTargetNotReplaceableError extends Error {}

async function discardStagedFile(sftp: SFTPWrapper, tmp: string): Promise<void> {
  try {
    await unlink(sftp, tmp)
  } catch {
    // Cleanup is best effort.
  }
}

/**
 * With `computedFrom` (the bytes the edit was made from, null for absent), returns false without
 * publishing when the file changed since, so the caller redoes its edit instead of clobbering a save.
 */
export async function writeTextFileRemoteAtomic(
  sftp: SFTPWrapper,
  remotePath: string,
  content: string,
  options?: { computedFrom: string | null }
): Promise<boolean> {
  await mkdirpRemote(sftp, dirnamePosix(remotePath))
  try {
    const existing = await readFile(sftp, remotePath)
    if (existing === content) {
      return true
    }
  } catch {
    // Retry through the atomic write path after a failed read.
  }

  const target = await resolveLinkedFileRemote(sftp, remotePath)
  const mode = await getRemoteFileModeOrDefault(sftp, remotePath, DEFAULT_REMOTE_CONFIG_MODE)
  if (target !== remotePath) {
    try {
      return await replaceTextFile(sftp, remotePath, target, content, mode, options)
    } catch (err) {
      if (!(err instanceof LinkedTargetNotReplaceableError) && !isWriteRefusedError(err)) {
        throw err
      }
      // Replacing the link is the only way left to install (bind-mounted file, other owner).
    }
  }
  return await replaceTextFile(sftp, remotePath, remotePath, content, mode, options, target)
}

/** Null text leaves the file alone. */
export type RemoteTextEdit<Result> = { text: string | null; result: Result }

/** A save made after the read is kept: the edit runs again on it, and fails after three tries. */
export async function editTextFileRemote<Result>(
  sftp: SFTPWrapper,
  remotePath: string,
  edit: (current: string | null) => Promise<RemoteTextEdit<Result>>
): Promise<Result> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readTextFileRemote(sftp, remotePath)
    const { text, result } = await edit(current)
    if (
      text === null ||
      (await writeTextFileRemoteAtomic(sftp, remotePath, text, { computedFrom: current }))
    ) {
      return result
    }
  }
  throw new Error(`${remotePath} kept changing while Orca updated it`)
}

/** Stages `content` beside `target`, so publishing it is a same-filesystem rename. */
async function replaceTextFile(
  sftp: SFTPWrapper,
  remotePath: string,
  target: string,
  content: string,
  mode: number,
  options?: { computedFrom: string | null },
  expectedLiveTarget = target
): Promise<boolean> {
  const tmp = `${dirnamePosix(target)}/.${Date.now()}-${randomUUID()}.tmp`
  try {
    await writeFile(sftp, tmp, content, mode)
    // Not chown: SFTP follows links, so root could be tricked into giving away another file.
    if (target !== remotePath && !(await hasSameOwner(sftp, tmp, target))) {
      throw new LinkedTargetNotReplaceableError(`${target} belongs to another user or group`)
    }
    await chmod(sftp, tmp, mode)
    // Last check before publish; only this round trip is left for a save or retarget to slip through.
    if (options) {
      if ((await readTextFileRemote(sftp, remotePath)) !== options.computedFrom) {
        return false
      }
      if ((await resolveLinkedFileRemote(sftp, remotePath)) !== expectedLiveTarget) {
        return false
      }
    }
    if (options?.computedFrom === null) {
      try {
        await publishNewFileExclusive(sftp, tmp, target)
        return true
      } catch (err) {
        if (!isCreateConflictError(err) && !isWriteRefusedError(err)) {
          throw err
        }
        if ((await readTextFileRemote(sftp, remotePath)) !== null) {
          return false
        }
        // Still absent, so the filesystem refused the hard link itself.
        await renamePlain(sftp, tmp, target)
        return true
      }
    }
    await rename(sftp, tmp, target)
    return true
  } finally {
    await discardStagedFile(sftp, tmp)
  }
}
