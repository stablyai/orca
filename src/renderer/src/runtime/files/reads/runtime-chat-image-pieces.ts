import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { RuntimeFileReadChunkResult } from '#shared/file-content/runtime-file-read'
import { remoteFilePath } from '#shared/file-access/remote-file-locator'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import {
  getRuntimeEnvironmentRegistration,
  type RuntimeEnvironmentRegistration
} from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  readRemoteRuntimeFileChunk,
  statRemoteRuntimeFile,
  type RuntimeFileSnapshot,
  type RuntimeRemoteFileAddress
} from './runtime-file-range-client'
import {
  PAGED_REMOTE_FILE_MAX_BYTES,
  pagedFilePreviewResult,
  pinRemoteFileAddress,
  previewableBinaryMimeType,
  readFileInChunks,
  readRemoteFilePreview,
  REMOTE_FILE_CHANGED_DURING_READ_MESSAGE,
  type RendererRuntimeFilePreviewResult
} from './runtime-paged-file-read'

const FIRST_PIECE_BYTES = 64 * 1024
const MIN_PIECE_BYTES = 32 * 1024
const MAX_PIECE_BYTES = 512 * 1024 // The most `files.readChunk` serves.
const PIECE_TARGET_MS = 2_000

/** What a host's connection last carried in the target time; gone with the host's registration. */
const pieceSizes = new WeakMap<RuntimeEnvironmentRegistration, { link: string; bytes: number }>()

export type ChatImageRead = {
  /** Asked before every piece; false abandons the read. */
  isWanted?: () => boolean
}

type ChatImagePieces = ChatImageRead & {
  environmentId: string
  maxBytes: number
  readPiece: (offset: number, length: number) => Promise<RuntimeFileReadChunkResult>
  /** The file as its first piece shows it, or without one as it is now; null when unknown. */
  look: (first?: RuntimeFileReadChunkResult) => Promise<RuntimeFileSnapshot | null>
}

/** A remote chat picture, in one reply when its host cannot send it in pieces or it changed. */
export async function readRemoteChatImage(
  address: RuntimeRemoteFileAddress,
  chatImage: ChatImageRead,
  maxPagedBytes = PAGED_REMOTE_FILE_MAX_BYTES
): Promise<RendererRuntimeFilePreviewResult> {
  const remote = pinRemoteFileAddress(address)
  const path = remoteFilePath(remote)
  const readPiece = (offset: number, length: number): Promise<RuntimeFileReadChunkResult> =>
    readRemoteRuntimeFileChunk(remote, offset, length, true)
  // Not `stat` for workspace files: a mount can report different times for the path and handle.
  const look = async (first?: RuntimeFileReadChunkResult): Promise<RuntimeFileSnapshot | null> =>
    remote.grantId ? statRemoteRuntimeFile(remote) : pieceSnapshot(first ?? (await readPiece(0, 1)))
  const { environmentId } = remote.target
  const pieces = { environmentId, maxBytes: maxPagedBytes, readPiece, look, ...chatImage }
  const bytes = previewableBinaryMimeType(path) ? await readChatImageInPieces(pieces) : null
  const options = { pageOversized: true, preferBinaryBytes: true, maxPagedBytes }
  return bytes
    ? pagedFilePreviewResult(path, bytes, options)
    : readRemoteFilePreview(remote, options)
}

/** Null when the host cannot serve pieces, or they do not make one version of the picture. */
export async function readChatImageInPieces({
  environmentId,
  maxBytes,
  readPiece,
  look,
  isWanted
}: ChatImagePieces): Promise<Uint8Array<ArrayBuffer> | null> {
  const host = getRuntimeEnvironmentRegistration(environmentId)
  const readSized = async (offset: number): Promise<RuntimeFileReadChunkResult> => {
    if (isWanted?.() === false) {
      throw new Error('Nobody shows this picture any more.')
    }
    const link = connectionOf(environmentId)
    const known = host && pieceSizes.get(host)
    const length = known?.link === link ? known.bytes : FIRST_PIECE_BYTES
    const startedAt = performance.now()
    const piece = await readPiece(offset, length).catch((error: unknown) => {
      if (host) {
        pieceSizes.delete(host)
      }
      throw error
    })
    const tookMs = performance.now() - startedAt
    // A short last piece shows how slow a link is, never how quick.
    if (host && (!piece.eof || tookMs > PIECE_TARGET_MS)) {
      const fits = Math.floor((piece.bytesRead * PIECE_TARGET_MS) / tookMs)
      const bytes = Math.max(Math.min(fits, MAX_PIECE_BYTES), MIN_PIECE_BYTES)
      pieceSizes.set(host, { link, bytes })
    }
    return piece
  }
  try {
    const first = await readSized(0)
    const whole = { size: first.bytesRead, mtime: 0, isDirectory: false }
    const before = first.eof ? whole : await look(first)
    if (!before) {
      return null
    }
    const looked = [before]
    const paged = await readFileInChunks(
      {
        stat: async () =>
          looked.pop() ?? (first.eof ? before : ((await look()) ?? { ...before, size: -1 })),
        readChunk: async (offset) => (offset === 0 ? first : readSized(offset))
      },
      { maxBytes }
    )
    return paged.kind === 'ok' ? paged.bytes : null
  } catch (error) {
    if (asksForOneReply(error)) {
      return null
    }
    throw error
  }
}

function pieceSnapshot(piece: RuntimeFileReadChunkResult): RuntimeFileSnapshot | null {
  const { size, mtime, ctime } = piece
  return size === undefined || mtime === undefined
    ? null
    : { size, mtime, ctime, isDirectory: false }
}

function connectionOf(environmentId: string): string {
  const contact = readRuntimeHostStatusEntry(environmentId)?.hostContactEpoch ?? 0
  return `${getRuntimeEnvironmentConnectionGeneration(environmentId)}:${contact}`
}

function asksForOneReply(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError
    ? error.code === 'method_not_found' || error.code === 'runtime_error'
    : error instanceof Error && error.message === REMOTE_FILE_CHANGED_DURING_READ_MESSAGE
}
