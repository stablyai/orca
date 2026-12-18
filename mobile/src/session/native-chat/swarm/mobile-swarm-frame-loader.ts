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

export type MobileSwarmFrameCache = {
  generation: number
  urls: Map<string, string>
}

export function createMobileSwarmFrameCache(): MobileSwarmFrameCache {
  return { generation: 0, urls: new Map() }
}

export function clearMobileSwarmFrameCache(cache: MobileSwarmFrameCache): void {
  cache.generation += 1
  cache.urls.clear()
}

const frameMimeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp'])
const frameErrorSchema = z.enum(['not_found', 'forbidden', 'too_large', 'unsupported_location'])

const readFrameReplySchema = z.union([
  z.object({
    ok: z.literal(true),
    mimeType: frameMimeSchema,
    base64: z.string(),
    byteOffset: z.number(),
    totalBytes: z.number(),
    complete: z.boolean(),
    etag: z.string().optional()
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
  cache: MobileSwarmFrameCache,
  client: RpcClient,
  target: SwarmTarget,
  framePath: string
): Promise<string | null> {
  const cached = cache.urls.get(framePath)
  if (cached !== undefined) {
    return cached
  }
  const generation = cache.generation
  try {
    let offset = 0
    let expectedMime: AntigravitySwarmFrameMimeType | null = null
    let expectedTotal: number | null = null
    let expectedEtag: string | undefined
    let completed = false
    const chunks: Uint8Array[] = []
    for (let i = 0; i < MAX_FRAME_CHUNKS; i += 1) {
      if (cache.generation !== generation) {
        return null
      }
      const response = await mobileSwarmReadFrameOp.request(
        client,
        { target, framePath, offset },
        { timeoutMs: MOBILE_SWARM_RPC_TIMEOUT_MS, budgetSpansConnect: true }
      )
      if (!response.ok || cache.generation !== generation) {
        return null
      }
      const res: AntigravitySwarmReadFrameResult | null = mobileSwarmReadFrameOp.interpret(response)
      if (!res || !res.ok || cache.generation !== generation) {
        return null
      }
      if (i === 0) {
        expectedMime = res.mimeType
        expectedTotal = res.totalBytes
        expectedEtag = res.etag
      } else if (
        res.mimeType !== expectedMime ||
        res.totalBytes !== expectedTotal ||
        res.byteOffset !== offset ||
        (expectedEtag !== undefined && res.etag !== expectedEtag)
      ) {
        return null
      }
      if (i === 0 && res.complete) {
        const url = `data:${res.mimeType};base64,${res.base64}`
        cacheFrame(cache.urls, framePath, url)
        return url
      }
      const bytes = decodeBase64Bytes(res.base64)
      if (bytes.byteLength === 0 && !res.complete) {
        return null
      }
      chunks.push(bytes)
      offset = res.byteOffset + bytes.byteLength
      if (res.complete) {
        completed = true
        break
      }
    }
    if (
      !completed ||
      !expectedMime ||
      expectedTotal === null ||
      offset !== expectedTotal ||
      cache.generation !== generation
    ) {
      return null
    }
    const combined = new Uint8Array(offset)
    let cursor = 0
    for (const chunk of chunks) {
      combined.set(chunk, cursor)
      cursor += chunk.byteLength
    }
    const url = `data:${expectedMime};base64,${encodeBase64Bytes(combined)}`
    cacheFrame(cache.urls, framePath, url)
    return url
  } catch {
    return null
  }
}
