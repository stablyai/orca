import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  readTranscriptSlice,
  transcriptFileStat
} from '../transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../transcript-filesystem/wsl-transcript-fs-error'
import { isZstdTranscriptPath } from '../transcript-streaming/transcript-zstd-decompression'

const BOUNDARY_FINGERPRINT_BYTES = 64

export function extendTranscriptBoundary(previous: Buffer, chunk: Buffer): Buffer {
  const chunkBytes = Math.min(chunk.length, BOUNDARY_FINGERPRINT_BYTES)
  const previousBytes = Math.min(previous.length, BOUNDARY_FINGERPRINT_BYTES - chunkBytes)
  const boundary = Buffer.allocUnsafeSlow(previousBytes + chunkBytes)
  previous.copy(boundary, 0, previous.length - previousBytes)
  chunk.copy(boundary, previousBytes, chunk.length - chunkBytes)
  return boundary
}

export type TranscriptFileVersion = {
  identity: string
  size: number
  mtimeMs: number
  ctimeMs: number
}

export async function readTranscriptFileVersion(
  filePath: string,
  signal?: AbortSignal
): Promise<TranscriptFileVersion> {
  const value = await transcriptFileStat(filePath, 'exact', signal)
  return {
    identity: `${value.dev}:${value.ino}`,
    size: value.size,
    mtimeMs: value.mtimeMs,
    ctimeMs: value.ctimeMs
  }
}

export async function boundaryFingerprint(
  filePath: string,
  offset: number,
  signal?: AbortSignal
): Promise<string> {
  if (offset <= 0) {
    return ''
  }
  const start = Math.max(0, offset - BOUNDARY_FINGERPRINT_BYTES)
  const slice = await readTranscriptSlice(filePath, start, offset - start, 'exact', signal)
  return slice.toString('base64')
}

export function transcriptFileVersionChanged(
  current: TranscriptFileVersion,
  previous: TranscriptFileVersion
): boolean {
  return (
    current.identity !== previous.identity ||
    current.size !== previous.size ||
    current.mtimeMs !== previous.mtimeMs ||
    current.ctimeMs !== previous.ctimeMs
  )
}

export function transcriptFileReplacement(
  current: TranscriptFileVersion,
  watchedVersion: TranscriptFileVersion | null,
  state: { offset: number; boundary: Buffer },
  currentBoundary: string,
  treatGrowthAsReplacement = false
): { identityChanged: boolean; contentReplaced: boolean } {
  const identityChanged = watchedVersion !== null && current.identity !== watchedVersion.identity
  const sameSizeVersionChanged =
    watchedVersion !== null &&
    current.identity === watchedVersion.identity &&
    current.size === watchedVersion.size &&
    transcriptFileVersionChanged(current, watchedVersion)
  const contentReplaced =
    identityChanged ||
    sameSizeVersionChanged ||
    current.size < state.offset ||
    (treatGrowthAsReplacement && current.size !== state.offset) ||
    (state.offset > 0 && state.boundary.toString('base64') !== currentBoundary)
  return { identityChanged, contentReplaced }
}

/** Remember deterministic compressed decode failures so unchanged broken `.zst` files do not spin. */
export function createCompressedFailureGuard(filePath: string) {
  const active = isZstdTranscriptPath(filePath)
  let [failed, attempted]: (TranscriptFileVersion | null)[] = [null, null]
  const unchanged = (v: TranscriptFileVersion) =>
    failed !== null && !transcriptFileVersionChanged(v, failed)
  return {
    active,
    shouldSkip: unchanged,
    begin: (v: TranscriptFileVersion) => (unchanged(v) ? true : ((attempted = v), false)),
    clear: () => void (failed = attempted = null),
    recordFailure: (error: unknown): boolean => {
      const version = attempted
      attempted = null
      if (isENOENT(error)) {
        failed = null
      } else if (active && version && !(error instanceof WslTranscriptFsError)) {
        failed = version
        return true
      }
      return false
    }
  }
}
