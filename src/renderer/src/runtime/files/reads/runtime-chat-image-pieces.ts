import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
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
  type RuntimeRemoteFileAddress
} from './runtime-file-range-client'
import {
  assertStillWanted,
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
  /** Asked before every request for the picture; false gives the read up. */
  isWanted?: () => boolean
  /** The size its host granted, for hosts that leave it out of every piece. */
  byteLength?: number
}

type ChatImagePieces = ChatImageRead & {
  environmentId: string
  maxBytes: number
  /** Each piece carries the size and times its host saw before reading, or the host refuses any
   *  version but the first piece's. */
  readPiece: (offset: number, length: number) => Promise<RuntimeFileReadChunkResult>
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
  const { environmentId } = remote.target
  const pieces = { environmentId, maxBytes: maxPagedBytes, readPiece, ...chatImage }
  const bytes = previewableBinaryMimeType(path) ? await readChatImageInPieces(pieces) : null
  const options = { pageOversized: true, preferBinaryBytes: true, maxPagedBytes }
  return bytes
    ? pagedFilePreviewResult(path, bytes, options)
    : readRemoteFilePreview(remote, options, chatImage.isWanted)
}

/** Null when the host cannot serve pieces, or they do not make one version of the picture. */
export async function readChatImageInPieces({
  environmentId,
  maxBytes,
  readPiece,
  isWanted,
  byteLength
}: ChatImagePieces): Promise<Uint8Array<ArrayBuffer> | null> {
  const host = getRuntimeEnvironmentRegistration(environmentId)
  const readSized = async (offset: number): Promise<RuntimeFileReadChunkResult> => {
    assertStillWanted(isWanted)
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
    assertStillWanted(isWanted)
    return piece
  }
  try {
    const first = await readSized(0)
    const size = first.size ?? byteLength ?? (first.eof ? first.bytesRead : undefined)
    if (size !== undefined) {
      const paged = await readFileInChunks(
        {
          // The pieces say whether the file changed, so nothing is asked before or after them.
          stat: async () => ({ size, mtime: 0, isDirectory: false }),
          readChunk: async (offset) => (offset === 0 ? first : readSized(offset))
        },
        { maxBytes }
      )
      if (paged.kind === 'ok') {
        return paged.bytes
      }
      if (paged.kind === 'too_large') {
        throw new Error('file_too_large')
      }
    }
  } catch (error) {
    if (!asksForOneReply(error)) {
      throw error
    }
  }
  return null
}

function connectionOf(environmentId: string): string {
  const contact = readRuntimeHostStatusEntry(environmentId)?.hostContactEpoch ?? 0
  return `${getRuntimeEnvironmentConnectionGeneration(environmentId)}:${contact}`
}

function asksForOneReply(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError
    ? isMethodMissing(error, HOSTS_BEFORE.v1_4_248) || error.code === 'runtime_error'
    : error instanceof Error && error.message === REMOTE_FILE_CHANGED_DURING_READ_MESSAGE
}
