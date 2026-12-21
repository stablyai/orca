import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  AntigravitySwarmFrameMimeType,
  AntigravitySwarmReadFrameResult,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { decodeBase64ToBytes, encodeBytesToBase64 } from './swarm-board-model'

const RPC_TIMEOUT_MS = 15_000
const MAX_FRAME_CACHE_ENTRIES = 24
const MAX_FRAME_CHUNKS = 64

export type SwarmFrameCache = {
  generation: number
  urls: Map<string, string>
  inFlight: Map<string, Promise<string | null>>
}

export function createSwarmFrameCache(): SwarmFrameCache {
  return { generation: 0, urls: new Map(), inFlight: new Map() }
}

export function clearSwarmFrameCache(cache: SwarmFrameCache): void {
  cache.generation += 1
  cache.urls.clear()
  cache.inFlight.clear()
}

function rememberFrame(cache: Map<string, string>, key: string, value: string): void {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > MAX_FRAME_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
}

export function fetchSwarmFrameDataUrl(
  cache: SwarmFrameCache,
  runtimeTarget: RuntimeClientTarget,
  target: SwarmTarget,
  framePath: string
): Promise<string | null> {
  const cached = cache.urls.get(framePath)
  if (cached !== undefined) {
    return Promise.resolve(cached)
  }
  const pending = cache.inFlight.get(framePath)
  if (pending !== undefined) {
    return pending
  }
  const generation = cache.generation

  const promise = (async (): Promise<string | null> => {
    try {
      let offset = 0
      let expectedMime: AntigravitySwarmFrameMimeType | null = null
      let expectedTotal: number | null = null
      let expectedEtag: string | undefined
      let completed = false
      const byteChunks: Uint8Array[] = []
      for (let step = 0; step < MAX_FRAME_CHUNKS; step += 1) {
        if (cache.generation !== generation) {
          return null
        }
        const res = await callRuntimeRpc<AntigravitySwarmReadFrameResult>(
          runtimeTarget,
          'antigravitySwarm.readFrame',
          { target, framePath, offset },
          { timeoutMs: RPC_TIMEOUT_MS }
        )
        if (!res.ok || cache.generation !== generation) {
          return null
        }
        if (step === 0) {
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
        if (step === 0 && res.complete) {
          const url = `data:${res.mimeType};base64,${res.base64}`
          rememberFrame(cache.urls, framePath, url)
          return url
        }
        const decoded = decodeBase64ToBytes(res.base64)
        if (decoded.byteLength === 0 && !res.complete) {
          return null
        }
        byteChunks.push(decoded)
        offset = res.byteOffset + decoded.byteLength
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
      for (const chunk of byteChunks) {
        combined.set(chunk, cursor)
        cursor += chunk.byteLength
      }
      const url = `data:${expectedMime};base64,${encodeBytesToBase64(combined)}`
      rememberFrame(cache.urls, framePath, url)
      return url
    } catch {
      return null
    } finally {
      if (cache.generation === generation) {
        cache.inFlight.delete(framePath)
      }
    }
  })()

  cache.inFlight.set(framePath, promise)
  return promise
}
