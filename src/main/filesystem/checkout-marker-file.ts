import { constants, type BigIntStats } from 'node:fs'
import {
  NodeFileNotRegularError,
  NodeFileReadTooLargeError,
  readNodeFileHandleWithinLimit
} from '#shared/file-content/node-bounded-file-reader'
import {
  MAX_GITFILE_BYTES,
  parseGitdirMarkerPayload
} from '#shared/git/metadata/gitdir-marker-payload'
import { lstatBigInt, open } from './asar-transparent-fs'

class MetadataChangedError extends Error {}

function sameFile(before: BigIntStats, after: BigIntStats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.ctimeNs === after.ctimeNs &&
    before.size === after.size
  )
}

type MarkerFile = { kind: 'file'; gitdir: string } | { kind: 'other' } | { kind: 'changed' }
export async function readCheckoutMarkerFile(
  path: string,
  entry: BigIntStats,
  signal?: AbortSignal
): Promise<MarkerFile> {
  if (!entry.isFile() || entry.size > MAX_GITFILE_BYTES) {
    return { kind: 'other' }
  }
  try {
    const buffer = await readCheckoutMetadata(path, entry, signal)
    signal?.throwIfAborted()
    const after = await lstatBigInt(path)
    if (!after.isFile()) {
      return { kind: 'other' }
    }
    if (!sameFile(entry, after)) {
      return { kind: 'changed' }
    }
    const gitdir = parseGitdirMarkerPayload(buffer.toString('utf8'))
    return gitdir && !gitdir.includes('\0') ? { kind: 'file', gitdir } : { kind: 'other' }
  } catch (error) {
    if (error instanceof MetadataChangedError) {
      return { kind: 'changed' }
    }
    if (error instanceof NodeFileReadTooLargeError || error instanceof NodeFileNotRegularError) {
      return { kind: 'other' }
    }
    throw error
  }
}

export async function readCheckoutMetadata(
  path: string,
  entry?: BigIntStats,
  signal?: AbortSignal
): Promise<Buffer> {
  signal?.throwIfAborted()
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK)
  const handle = await open(path, flags)
  try {
    const { buffer, stats } = await readNodeFileHandleWithinLimit(handle, MAX_GITFILE_BYTES, {
      regularFileOnly: true,
      signal
    })
    signal?.throwIfAborted()
    if (entry) {
      if (
        !sameFile(entry, await handle.stat({ bigint: true })) ||
        BigInt(buffer.length) !== entry.size
      ) {
        throw new MetadataChangedError('Git marker changed while reading.')
      }
    } else {
      const after = await handle.stat()
      if (
        buffer.length !== stats.size ||
        after.size !== stats.size ||
        after.ctimeMs !== stats.ctimeMs
      ) {
        throw new MetadataChangedError('Git metadata changed while reading.')
      }
    }
    return buffer
  } finally {
    await handle.close()
  }
}
