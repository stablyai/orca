import * as z from 'zod'
import type {
  AntigravitySwarmFrameMimeType,
  AntigravitySwarmReadFrameResult,
  SwarmTarget
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

const MOBILE_SWARM_RPC_TIMEOUT_MS = 15_000
const MAX_FRAME_CACHE_ENTRIES = 16
const MAX_FRAME_CHUNKS = 64

const frameMimeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp'])
const frameErrorSchema = z.enum(['not_found', 'forbidden', 'too_large', 'unsupported_location'])

const readFrameReplySchema = z.union([
  z.object({
    ok: z.literal(true),
    mimeType: frameMimeSchema,
    base64: z.string(),
    byteOffset: z.number(),
    totalBytes: z.number(),
    complete: z.boolean()
  }),
  z.object({
    ok: z.literal(false),
    error: frameErrorSchema
  })
])

const mobileSwarmReadFrameOp = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'antigravitySwarm.readFrame',
    method: 'antigravitySwarm.readFrame',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('antigravity-swarm-read-frame', readFrameReplySchema)
  })
)

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + CHUNK)))
  }
  return btoa(binary)
}

function cacheFrame(cache: Map<string, string>, key: string, url: string): void {
  cache.delete(key)
  cache.set(key, url)
  if (cache.size > MAX_FRAME_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
}

export async function fetchMobileSwarmFrameDataUrl(
  cache: Map<string, string>,
  client: RpcClient,
  target: SwarmTarget,
  framePath: string
): Promise<string | null> {
  const cached = cache.get(framePath)
  if (cached !== undefined) {
    return cached
  }
  try {
    let offset = 0
    let mimeType: AntigravitySwarmFrameMimeType | null = null
    let totalBytes = 0
    const chunks: Uint8Array[] = []
    for (let i = 0; i < MAX_FRAME_CHUNKS; i += 1) {
      const response = await mobileSwarmReadFrameOp.request(
        client,
        { target, framePath, offset },
        { timeoutMs: MOBILE_SWARM_RPC_TIMEOUT_MS, budgetSpansConnect: true }
      )
      if (!response.ok) {
        return null
      }
      const res: AntigravitySwarmReadFrameResult | null = mobileSwarmReadFrameOp.interpret(response)
      if (!res || !res.ok) {
        return null
      }
      mimeType = res.mimeType
      totalBytes = res.totalBytes
      if (i === 0 && res.complete) {
        const url = `data:${res.mimeType};base64,${res.base64}`
        cacheFrame(cache, framePath, url)
        return url
      }
      const bytes = decodeBase64Bytes(res.base64)
      chunks.push(bytes)
      offset = res.byteOffset + bytes.byteLength
      if (res.complete || offset >= totalBytes || bytes.byteLength === 0) {
        break
      }
    }
    if (!mimeType || chunks.length === 0) {
      return null
    }
    const combined = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0))
    let cursor = 0
    for (const chunk of chunks) {
      combined.set(chunk, cursor)
      cursor += chunk.byteLength
    }
    const url = `data:${mimeType};base64,${encodeBase64Bytes(combined)}`
    cacheFrame(cache, framePath, url)
    return url
  } catch {
    return null
  }
}
