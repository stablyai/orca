import type { SFTPWrapper } from 'ssh2'
import {
  DEFAULT_REMOTE_CONFIG_MODE,
  readFile,
  writeFile,
  getRemoteFileModeOrDefault,
  publishNewFileExclusive,
  rename,
  unlink,
  chmod,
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
import { remoteStagingPath } from '../../../../shared/agent-hook-listener/transport/remote-staging-path'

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

/** The file a write must land in: a linked config's target, so a dotfiles link survives the write. */
async function resolveLinkedFileRemote(sftp: SFTPWrapper, remotePath: string): Promise<string> {
  if (!(await isSymlink(sftp, remotePath))) {
    return remotePath
  }
  try {
    await stat(sftp, remotePath)
  } catch (err) {
    if (isNoEntryError(err)) {
      throw new Error(`${remotePath} links to a file that does not exist`)
    }
    throw err
  }
  return await realpath(sftp, remotePath)
}

/** Stages `content` beside `target`, so publishing it is a same-filesystem rename. */
async function stageTextFile(
  sftp: SFTPWrapper,
  target: string,
  content: string,
  mode: number
): Promise<string> {
  const tmp = remoteStagingPath(target)
  try {
    await writeFile(sftp, tmp, content, mode)
    await chmod(sftp, tmp, mode)
    return tmp
  } catch (err) {
    await discardStagedFile(sftp, tmp)
    throw err
  }
}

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

  let target = await resolveLinkedFileRemote(sftp, remotePath)
  const mode = await getRemoteFileModeOrDefault(sftp, remotePath, DEFAULT_REMOTE_CONFIG_MODE)
  let tmp: string
  try {
    tmp = await stageTextFile(sftp, target, content, mode)
  } catch (err) {
    if (target === remotePath || !isWriteRefusedError(err)) {
      throw err
    }
    // A read-only target (such as the Nix store) can only be overridden by replacing the link.
    target = remotePath
    tmp = await stageTextFile(sftp, target, content, mode)
  }
  try {
    // Last check before publish; only this round trip is left for a save to slip through.
    if (options && (await readTextFileRemote(sftp, remotePath)) !== options.computedFrom) {
      return false
    }
    if (options?.computedFrom === null) {
      try {
        await publishNewFileExclusive(sftp, tmp, target)
        return true
      } catch (err) {
        if (isCreateConflictError(err) && (await readTextFileRemote(sftp, remotePath)) !== null) {
          return false
        }
        throw err
      }
    }
    await rename(sftp, tmp, target)
    return true
  } finally {
    await discardStagedFile(sftp, tmp)
  }
}
