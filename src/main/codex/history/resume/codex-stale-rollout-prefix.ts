import { constants } from 'node:fs'
import { copyFile, link, open, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { ensureDirectory } from '../../../filesystem/ensure-directory'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import {
  holdThreadLockFolders,
  WRITER_LOCKS,
  type ThreadLockFoldersHold
} from '../shared-store/codex-thread-writer-locks'

const PREFIX_CHUNK_BYTES = 64 * 1024

type FileState = {
  dev: bigint
  ino: bigint
  size: bigint
  mtimeNs: bigint
}

function regularFileState(stats: Awaited<ReturnType<typeof lstatIfPresent>>): FileState | null {
  if (!stats?.isFile() || stats.isSymbolicLink()) {
    return null
  }
  return stats
}

function sameFileState(left: FileState | null, right: FileState | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs
  )
}

async function readChunk(
  handle: Awaited<ReturnType<typeof open>>,
  buffer: Buffer,
  length: number,
  position: number
): Promise<number> {
  let total = 0
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, position + total)
    if (bytesRead === 0) {
      break
    }
    total += bytesRead
  }
  return total
}

async function sharesBytePrefix(prefixPath: string, fullPath: string, length: number) {
  const [prefix, full] = await Promise.all([open(prefixPath, 'r'), open(fullPath, 'r')])
  try {
    const prefixBytes = Buffer.allocUnsafe(Math.min(PREFIX_CHUNK_BYTES, length))
    const fullBytes = Buffer.allocUnsafe(prefixBytes.length)
    let position = 0
    while (position < length) {
      const chunkLength = Math.min(prefixBytes.length, length - position)
      const [prefixRead, fullRead] = await Promise.all([
        readChunk(prefix, prefixBytes, chunkLength, position),
        readChunk(full, fullBytes, chunkLength, position)
      ])
      if (
        prefixRead !== chunkLength ||
        fullRead !== chunkLength ||
        !prefixBytes.subarray(0, chunkLength).equals(fullBytes.subarray(0, chunkLength))
      ) {
        return false
      }
      position += chunkLength
    }
    return true
  } finally {
    await Promise.all([prefix.close(), full.close()])
  }
}

async function holdTargetRolloutWriter(targetHome: string, writerIds: readonly string[]) {
  const locksDirectory = join(targetHome, WRITER_LOCKS)
  try {
    await ensureDirectory(locksDirectory)
    const hold = await holdThreadLockFolders([locksDirectory], undefined, writerIds)
    if (!hold) {
      return null
    }
    const heldLocks = await Promise.all(
      writerIds.map((id) => lstatIfPresent(join(locksDirectory, `${id}.lock`)))
    )
    if (heldLocks.some(Boolean)) {
      await hold.release()
      return null
    }
    return hold
  } catch {
    return null
  }
}

async function stageCompleteRollout(
  sourcePath: string,
  stagedPath: string
): Promise<FileState | null> {
  try {
    await link(sourcePath, stagedPath)
  } catch {
    try {
      await copyFile(sourcePath, stagedPath, constants.COPYFILE_EXCL)
      const handle = await open(stagedPath, 'r+')
      try {
        await handle.sync()
      } finally {
        await handle.close()
      }
    } catch {
      return null
    }
  }
  return regularFileState(await lstatIfPresent(stagedPath))
}

async function replaceUnderWriterHold(args: {
  sourcePath: string
  targetPath: string
  sourceState: FileState
  targetState: FileState
  hold: ThreadLockFoldersHold
}): Promise<boolean> {
  const { sourcePath, targetPath, sourceState, targetState, hold } = args
  try {
    const [currentSourceStats, currentTargetStats] = await Promise.all([
      lstatIfPresent(sourcePath),
      lstatIfPresent(targetPath)
    ])
    const currentSource = regularFileState(currentSourceStats)
    const currentTarget = regularFileState(currentTargetStats)
    if (
      !sameFileState(currentSource, sourceState) ||
      !sameFileState(currentTarget, targetState) ||
      targetState.size > BigInt(Number.MAX_SAFE_INTEGER) ||
      !(await sharesBytePrefix(targetPath, sourcePath, Number(targetState.size)))
    ) {
      return false
    }

    const stagedPath = join(
      dirname(targetPath),
      `.${basename(targetPath)}.orca-replace-${randomUUID()}`
    )
    let published = false
    try {
      const stagedState = await stageCompleteRollout(sourcePath, stagedPath)
      const [sourceAfterStats, targetAfterStats] = await Promise.all([
        lstatIfPresent(sourcePath),
        lstatIfPresent(targetPath)
      ])
      const sourceAfter = regularFileState(sourceAfterStats)
      const targetAfter = regularFileState(targetAfterStats)
      if (
        !stagedState ||
        stagedState.size !== sourceState.size ||
        !sameFileState(sourceAfter, sourceState) ||
        !sameFileState(targetAfter, targetState)
      ) {
        return false
      }
      await renameFileWithWindowsRetryAsync(stagedPath, targetPath)
      published = true
      return true
    } finally {
      if (!published) {
        await rm(stagedPath, { force: true }).catch(() => undefined)
      }
    }
  } finally {
    await hold.release().catch(() => undefined)
  }
}

/** Refresh a stale parent only when the target is proven to be a strict byte prefix of the source. */
export async function replaceStaleCodexRolloutPrefix(args: {
  sourcePath: string
  targetPath: string
  targetHome: string
}): Promise<boolean> {
  try {
    const [sourceStats, targetStats] = await Promise.all([
      lstatIfPresent(args.sourcePath),
      lstatIfPresent(args.targetPath)
    ])
    const sourceState = regularFileState(sourceStats)
    const targetState = regularFileState(targetStats)
    if (!sourceState || !targetState || targetState.size >= sourceState.size) {
      return false
    }
    if (
      targetState.size > BigInt(Number.MAX_SAFE_INTEGER) ||
      !(await sharesBytePrefix(args.targetPath, args.sourcePath, Number(targetState.size)))
    ) {
      return false
    }
    const rollout = parseCodexRolloutThreadId(args.sourcePath)
    if (!rollout) {
      return false
    }
    const writerIds = [...new Set([rollout.threadId, rollout.segmentId])]
    const hold = await holdTargetRolloutWriter(args.targetHome, writerIds)
    return hold ? await replaceUnderWriterHold({ ...args, sourceState, targetState, hold }) : false
  } catch {
    return false
  }
}
