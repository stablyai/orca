import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { detectImageFileSignature } from '../../../../shared/file-content/image-file-signature'
import { readNodeFileHandleWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import type { GitLfsPointer } from '../../objects/git-lfs-pointer'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
import { findEnclosingGitDir } from '../resolve-git-dir'

const LFS_IMAGE_READ_TIMEOUT_MS = 5_000

// Smudge can download objects, write logs and install hooks. Preview only verified local bytes.
export async function readCachedLfsImage(
  worktreePath: string,
  pointer: GitLfsPointer,
  options: GitRuntimeOptions
): Promise<Buffer | null> {
  if (options.signal?.aborted) {
    return null
  }
  // Network storage can stall in open(). Stop waiting while the read still owns any late handle.
  const timeout = AbortSignal.timeout(LFS_IMAGE_READ_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const read = findCachedImage(worktreePath, pointer, { ...options, signal })
  return waitForPromiseWithSignal(read, signal).catch(() => null)
}

async function findCachedImage(
  worktreePath: string,
  pointer: GitLfsPointer,
  options: GitRuntimeOptions
): Promise<Buffer | null> {
  const dirs = await findEnclosingGitDir(worktreePath, options)
  if (!dirs || options.signal?.aborted) {
    return null
  }
  const cached = await readObject(join(dirs.commonDir, 'lfs'), pointer, options.signal)
  if (cached || options.signal?.aborted) {
    return cached
  }
  const { stdout } = await gitExecFileAsync(
    ['config', '-z', '--get', 'lfs.storage'],
    gitReadOptionsForWorktree(worktreePath, options)
  )
  const storage = resolveGitMetadataPath(dirs.commonDir, stdout.split('\0')[0] ?? '', options)
  return storage ? readObject(storage, pointer, options.signal) : null
}

async function readObject(
  storage: string,
  { oid, size }: GitLfsPointer,
  signal?: AbortSignal
): Promise<Buffer | null> {
  const file = join(storage, 'objects', oid.slice(0, 2), oid.slice(2, 4), oid)
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const handle = await open(file, flags).catch(() => null)
  if (!handle) {
    return null
  }
  try {
    const { buffer } = await readNodeFileHandleWithinLimit(
      handle,
      Math.min(Number(size), MAX_GIT_SHOW_BYTES),
      { regularFileOnly: true, signal }
    )
    if (
      buffer.length !== Number(size) ||
      (!isBinaryBuffer(buffer) && !detectImageFileSignature(buffer))
    ) {
      return null
    }
    const hash = createHash('sha256')
    const sliceBytes = 1024 * 1024
    for (let offset = 0; offset < buffer.length; offset += sliceBytes) {
      if (offset > 0) {
        await setImmediate()
        signal?.throwIfAborted()
      }
      hash.update(buffer.subarray(offset, offset + sliceBytes))
    }
    return hash.digest('hex') === oid ? buffer : null
  } catch {
    return null
  } finally {
    await handle.close()
  }
}
