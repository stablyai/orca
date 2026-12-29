import { constants, type Stats } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { lstat, open, realpath } from '../../filesystem/asar-transparent-fs'
import { wslFileDistro, wslReader } from '../../wsl/filesystem/wsl-unc-read-limit'
import type {
  RuntimeUploadFileStreamRequest,
  StagedRuntimeUploadFileIdentity
} from '../../../shared/file-import/runtime-upload-staging-contract'
import { RuntimeUploadCancelledError } from './runtime-upload-cancellation'
import { formatByteCeiling, REMOTE_IMPORT_MAX_FILE_BYTES } from './runtime-import-limits'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { callRuntimeUploadFileMutation } from './runtime-upload-file-mutation'

// Base64 expands 384 KiB into the established 512 KiB wire chunk.
export const RUNTIME_UPLOAD_SLICE_BYTES = 384 * 1024

const RUNTIME_UPLOAD_CHUNK_TIMEOUT_MS = 30_000

export type RuntimeUploadFileStreamArgs = RuntimeUploadFileStreamRequest & {
  /** Canonical environment id or the complete relayed WSL id. */
  environmentId: string
  userDataPath: string
  signal?: AbortSignal
  /**
   * The user's cancel. Unlike `signal` it never aborts the in-flight chunk: the
   * renderer deletes the temp path, so no straggling append may land after it.
   */
  cancelSignal?: AbortSignal
  /** Called after each slice lands, so the drop UI can show how far along the file is. */
  onProgress?: (progress: { sentBytes: number; totalBytes: number }) => void
}

/** Keep source reads bounded and encode one wire slice at a time. */
export async function streamExternalFileToRuntime(
  args: RuntimeUploadFileStreamArgs
): Promise<{ byteLength: number }> {
  return streamExternalFileSlices({
    sourceRootPath: args.sourceRootPath,
    entryRelativePath: args.entryRelativePath,
    expected: args.expected,
    signal: args.signal,
    cancelSignal: args.cancelSignal,
    onProgress: args.onProgress,
    maxFileBytes: REMOTE_IMPORT_MAX_FILE_BYTES,
    limitLabel: 'per-file remote import limit',
    writeSlice: (bytes, offset, createMode) =>
      sendChunk(args, bytes.toString('base64'), offset > 0, createMode)
  })
}

export type ExternalFileSliceStreamArgs = {
  /** Client-local path of the dropped source (file, or root of a dropped directory). */
  sourceRootPath: string
  /** Path of this file within the dropped directory; empty when the source is a file. */
  entryRelativePath: string
  expected: StagedRuntimeUploadFileIdentity
  signal?: AbortSignal
  /** See `RuntimeUploadFileStreamArgs.cancelSignal`. */
  cancelSignal?: AbortSignal
  onProgress?: (progress: { sentBytes: number; totalBytes: number }) => void
  maxFileBytes: number
  /** Names the ceiling in the refusal, e.g. "per-file remote import limit". */
  limitLabel: string
  /** Fixed frame size and buffer ring for a windowed transfer. */
  frames?: { byteLength: number; window: number }
  /** Sends one slice; `offset` is in source bytes. An empty file sends one empty slice. */
  writeSlice: (bytes: Buffer, offset: number, createMode?: number) => Promise<void>
}

/** Recheck staged source identity while streaming; refuse changes before committing the temporary destination. */
export async function streamExternalFileSlices(
  args: ExternalFileSliceStreamArgs
): Promise<{ byteLength: number }> {
  const sourcePath = resolveEntrySourcePath(args.sourceRootPath, args.entryRelativePath)

  // The hidden upload destination is not a user-chosen path; name the source in errors.
  const displayPath = args.entryRelativePath || basename(args.sourceRootPath)
  const readSource = wslReader(sourcePath, args.signal)
  const lstatResult = await readSource(() => lstat(sourcePath))
  if (lstatResult.isSymbolicLink()) {
    throw new Error(`Symlink not allowed in '${displayPath}'`)
  }
  if (!lstatResult.isFile()) {
    throw new Error(`Unsupported file type in '${displayPath}'`)
  }
  if (args.entryRelativePath) {
    await readSource(() => assertEntryInsideRoot(args.sourceRootPath, sourcePath, displayPath))
  }
  // Before the identity check, so a cancelled upload of an edited file reads as cancelled.
  throwIfCancelled(args.cancelSignal)
  assertMatchesStagedIdentity(lstatResult, args.expected, displayPath)

  args.signal?.throwIfAborted()

  const handle = await readSource(
    () => open(sourcePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)),
    'open'
  )
  try {
    const openedStat = await readSource(() => handle.stat())
    if (!openedStat.isFile()) {
      throw new Error(`Unsupported file type in '${displayPath}'`)
    }
    if (!isSameFile(openedStat, lstatResult)) {
      throw new Error(`File changed during upload: '${displayPath}'`)
    }
    // Validate the opened handle too: the source can be swapped between lstat and open.
    assertMatchesStagedIdentity(openedStat, args.expected, displayPath)

    const totalBytes = openedStat.size
    // Staging and transfer are separate calls; enforce the size limit where bytes move.
    if (totalBytes > args.maxFileBytes) {
      throw new Error(
        `'${displayPath}' is ${formatByteCeiling(totalBytes)}, over the ` +
          `${formatByteCeiling(args.maxFileBytes)} ${args.limitLabel}`
      )
    }
    const createMode = process.platform === 'win32' ? undefined : openedStat.mode & 0o777
    if (totalBytes === 0) {
      // Empty sources still need a temporary destination for commitUpload to rename.
      await args.writeSlice(Buffer.alloc(0), 0, createMode)
      args.onProgress?.({ sentBytes: 0, totalBytes: 0 })
    } else {
      const sliceBytes = args.frames?.byteLength ?? RUNTIME_UPLOAD_SLICE_BYTES
      // Amortize the WSL round trip without changing the wire frames or their reuse window.
      const slices = wslFileDistro(sourcePath) ? 3 : 1
      const readBytes = sliceBytes * slices
      const window = 1 + Math.ceil(((args.frames?.window ?? 1) - 1) / slices)
      const buffers = Array.from(
        { length: Math.min(window, Math.ceil(totalBytes / readBytes)) },
        () => Buffer.allocUnsafe(Math.min(readBytes, totalBytes))
      )
      let offset = 0
      for (let index = 0; offset < totalBytes; index += 1) {
        args.signal?.throwIfAborted()
        throwIfCancelled(args.cancelSignal)
        const buffer = buffers[index % buffers.length]!
        const length = Math.min(buffer.byteLength, totalBytes - offset)
        let read = 0
        do {
          const { bytesRead } = await readSource(() =>
            handle.read(buffer, read, length - read, offset + read)
          )
          if (bytesRead === 0) {
            throw new Error(`File truncated during upload: '${displayPath}'`)
          }
          read += bytesRead
        } while (args.frames && read < length)
        for (let start = 0; start < read; start += sliceBytes) {
          args.signal?.throwIfAborted()
          await args.writeSlice(
            buffer.subarray(start, Math.min(read, start + sliceBytes)),
            offset + start,
            offset + start === 0 ? createMode : undefined
          )
        }
        offset += read
        // Why: reported after the chunk is acknowledged, so the bar tracks bytes the
        // runtime actually has rather than bytes handed to the socket.
        args.onProgress?.({ sentBytes: offset, totalBytes })
      }
    }
    // Recheck before commit, including empty-file round trips; mtime catches same-size in-place edits.
    const afterReadStat = await readSource(() => handle.stat())
    if (afterReadStat.mtimeMs !== openedStat.mtimeMs || !isSameFile(afterReadStat, openedStat)) {
      throw new Error(`File changed during upload: '${displayPath}'`)
    }
    // A cancel during the final write or stat would otherwise resolve and let the renderer commit.
    throwIfCancelled(args.cancelSignal)
    return { byteLength: totalBytes }
  } finally {
    await readSource(() => handle.close(), 'close')
  }
}

/** Some filesystems report zero inode/device; compare them only when available, retaining size/mtime checks. */
function assertMatchesStagedIdentity(
  observed: Stats,
  expected: StagedRuntimeUploadFileIdentity,
  displayPath: string
): void {
  const changed =
    observed.size !== expected.byteLength ||
    observed.mtimeMs !== expected.modifiedAtMs ||
    (expected.inode !== 0 && observed.ino !== 0 && observed.ino !== expected.inode) ||
    (expected.deviceId !== 0 && observed.dev !== 0 && observed.dev !== expected.deviceId)
  if (changed) {
    throw new Error(`File changed since it was staged: '${displayPath}'`)
  }
}

function isSameFile(a: Stats, b: Stats): boolean {
  return (
    a.size === b.size &&
    (a.ino === 0 || b.ino === 0 || a.ino === b.ino) &&
    (a.dev === 0 || b.dev === 0 || a.dev === b.dev)
  )
}

async function sendChunk(
  args: RuntimeUploadFileStreamArgs,
  contentBase64: string,
  append: boolean,
  createMode?: number
): Promise<void> {
  // Main now owns chunk dispatch; each slice must still honor a concurrent manual disconnect.
  if (isRuntimeEnvironmentManuallyDisconnected(args.environmentId)) {
    throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
  }
  const response = await callRuntimeUploadFileMutation(args.userDataPath, {
    selector: args.environmentId,
    method: 'files.writeBase64Chunk',
    params: {
      worktree: args.worktree,
      relativePath: args.relativePath,
      contentBase64,
      append,
      ...(createMode === undefined ? {} : { createMode }),
      expectedSshTargetId: args.expectedSshTargetId,
      expectedSshConnectionGeneration: args.expectedSshConnectionGeneration,
      expectedExecutionHostId: args.expectedExecutionHostId
    },
    timeoutMs: RUNTIME_UPLOAD_CHUNK_TIMEOUT_MS,
    expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId,
    signal: args.signal,
    // An upload is the user's own act: it may wake an idle-stopped WSL host (#46567).
    wake: true,
    // Later chunks only follow the first.
    personAsked: !append
  })
  if (response.ok !== true) {
    throw new Error(response.error.message || response.error.code)
  }
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new RuntimeUploadCancelledError()
  }
}

function resolveEntrySourcePath(sourceRootPath: string, entryRelativePath: string): string {
  // Resolve exactly as staging does so both identity checks refer to the same source.
  const root = resolve(sourceRootPath)
  return entryRelativePath ? join(root, entryRelativePath) : root
}

async function assertEntryInsideRoot(
  sourceRootPath: string,
  candidatePath: string,
  displayPath: string
): Promise<void> {
  const rootRealPath = await realpath(sourceRootPath)
  const candidateRealPath = await realpath(candidatePath)
  const relativeToRoot = relative(rootRealPath, candidateRealPath)
  // Names beginning with .. are valid; only parent traversal escapes.
  if (
    relativeToRoot !== '' &&
    (relativeToRoot === '..' || relativeToRoot.startsWith(`..${sep}`) || isAbsolute(relativeToRoot))
  ) {
    throw new Error(`Path escaped upload root during upload: '${displayPath}'`)
  }
}
