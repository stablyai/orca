import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

const FIRST_PIECE_BYTES = 64 * 1024
const MIN_PIECE_BYTES = 32 * 1024
const MAX_PIECE_BYTES = 512 * 1024 // The most `files.readChunk` serves.
const PIECE_TARGET_MS = 2_000

/** What each host's current connection last carried in the target time. */
const pieceSizes = new Map<string, { connection: number; bytes: number }>()

/** `version` is equal for every piece of one file version; undefined when the host cannot tell. */
type ChatImagePiece = RuntimeFileReadChunkResult & { version: string | undefined }

/** A chat picture in pieces a slow link delivers in time, with room for other requests in between.
 *  Null when the host cannot serve it so, or the picture changed: ask for one reply instead. */
export async function readChatImageInPieces(
  environmentId: string,
  maxBytes: number,
  readPiece: (offset: number, length: number) => Promise<ChatImagePiece>
): Promise<Uint8Array<ArrayBuffer> | null> {
  const parts: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  let version: string | undefined
  for (;;) {
    const connection = getRuntimeEnvironmentConnectionGeneration(environmentId)
    const known = pieceSizes.get(environmentId)
    const length = known?.connection === connection ? known.bytes : FIRST_PIECE_BYTES
    const startedAt = performance.now()
    const piece = await readPiece(offset, length).catch(nullWhenRefused)
    if (!piece) {
      return null
    }
    const bytes = decodeBase64Bytes(piece.contentBase64)
    version ??= piece.version
    offset += bytes.length
    const stuck = !piece.eof && (version === undefined || bytes.length === 0)
    if (stuck || piece.version !== version || offset > maxBytes) {
      return null
    }
    parts.push(bytes)
    const tookMs = performance.now() - startedAt
    // A short last piece shows how slow a link is, never how quick.
    if (!piece.eof || tookMs > PIECE_TARGET_MS) {
      const fits = Math.min(Math.floor((bytes.length * PIECE_TARGET_MS) / tookMs), MAX_PIECE_BYTES)
      pieceSizes.set(environmentId, { connection, bytes: Math.max(fits, MIN_PIECE_BYTES) })
    }
    if (piece.eof) {
      return new Uint8Array(await new Blob(parts).arrayBuffer())
    }
  }
}

function nullWhenRefused(error: unknown): null {
  const code = error instanceof RuntimeRpcCallError ? error.code : undefined
  if (code === 'method_not_found' || code === 'runtime_error') {
    return null
  }
  throw error
}
