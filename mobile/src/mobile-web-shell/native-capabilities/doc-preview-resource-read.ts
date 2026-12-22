import { resolveMediaByteRange } from '../../../../src/shared/file-content/media-byte-range'
import { Buffer } from 'buffer'
import * as z from 'zod'
import type {
  MobileDocPreviewRequest,
  MobileDocPreviewResponse
} from '../../../modules/orca-mobile-web-shell/src/doc-preview'
import { docPreviewContentType } from '../../../../src/shared/document-preview/doc-preview-content-type'
import type { RpcSendParams } from '../../../../src/shared/rpc-contract/rpc-send-params'
import { defineRpcOperation, runRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

const CHUNK_BYTES = 384 * 1024
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024
const MAX_RANGE_BYTES = 2 * 1024 * 1024
const READ_BUDGET_MS = 10_000

const wholeRead = defineRpcOperation({
  name: 'files.mobile-document-preview',
  method: 'files.readDocPreview',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'document-preview',
    z.object({ content: z.string(), isBinary: z.boolean(), mimeType: z.string().optional() })
  )
})

const chunkRead = defineRpcOperation({
  name: 'files.mobile-document-preview-chunk',
  method: 'files.readDocPreviewChunk',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'document-preview-chunk',
    z.object({
      contentBase64: z.string(),
      size: z.number().int().nonnegative(),
      bytesRead: z.number().int().nonnegative(),
      mtimeMs: z.number(),
      ctimeMs: z.number(),
      mimeType: z.string().optional()
    })
  )
})

export function resolveDocPreviewRange(
  header: string,
  size: number
): { start: number; end: number } | null {
  const range = resolveMediaByteRange(header, size)
  return range
    ? { start: range.start, end: Math.min(range.end, range.start + MAX_RANGE_BYTES - 1) }
    : null
}

export async function readMobileDocPreviewResource(
  client: UnvalidatedRpcRequestPort,
  params: RpcSendParams<'files.readDocPreview'>,
  request: MobileDocPreviewRequest,
  signal: AbortSignal
): Promise<MobileDocPreviewResponse | null> {
  const contentType = docPreviewContentType(request.relativePath)
  const media = /^(audio|video)\//.test(contentType)
  const deadline = Date.now() + READ_BUDGET_MS
  const options = () => {
    const timeoutMs = deadline - Date.now()
    if (signal.aborted || timeoutMs <= 0) {
      throw new Error('Document preview read ended')
    }
    return { signal, timeoutMs, budgetSpansConnect: true, failWhenDisconnected: true }
  }
  if (!media && !request.range && request.method === 'GET') {
    try {
      const file = await runRpcOperation(client, wholeRead, params, options())
      if (file.isBinary && !file.content && !file.mimeType) {
        return null
      }
      const bytes = Buffer.from(file.content, file.isBinary ? 'base64' : 'utf8')
      if (bytes.length > MAX_RESOURCE_BYTES) {
        return null
      }
      return {
        status: 200,
        contentType,
        byteCount: bytes.length,
        contentBase64: bytes.toString('base64')
      }
    } catch (error) {
      if (!(error instanceof RpcRefusedError) || error.message !== 'file_too_large') {
        throw error
      }
    }
  }

  const read = (offset: number, length: number) =>
    runRpcOperation(
      client,
      chunkRead,
      {
        ...params,
        offset,
        length,
        ...(media ? { media } : {}),
        ...(request.relativePath === params.entryRelativePath ? { streamHtml: true } : {})
      },
      options()
    )
  const first = await read(0, 1)
  if (media && first.mimeType !== contentType) {
    return null
  }
  const range = request.range ? resolveDocPreviewRange(request.range, first.size) : null
  if (request.range && !range) {
    return {
      status: 416,
      contentType,
      byteCount: 0,
      contentBase64: '',
      contentRange: `bytes */${first.size}`
    }
  }
  const start = range?.start ?? 0
  const limit = range ? range.end + 1 : first.size
  if (request.method !== 'HEAD' && limit - start > MAX_RESOURCE_BYTES) {
    return null
  }
  const chunks: Buffer[] = []
  for (let offset = start; request.method === 'GET' && offset < limit;) {
    const length = Math.min(CHUNK_BYTES, limit - offset)
    const chunk = await read(offset, length)
    const bytes = Buffer.from(chunk.contentBase64, 'base64')
    if (
      bytes.length !== length ||
      chunk.bytesRead !== length ||
      first.size !== chunk.size ||
      first.mtimeMs !== chunk.mtimeMs ||
      first.ctimeMs !== chunk.ctimeMs
    ) {
      return null
    }
    chunks.push(bytes)
    offset += bytes.length
  }
  return {
    status: range ? 206 : 200,
    contentType,
    byteCount: limit - start,
    contentBase64: Buffer.concat(chunks).toString('base64'),
    ...(range ? { contentRange: `bytes ${start}-${range.end}/${first.size}` } : {})
  }
}
