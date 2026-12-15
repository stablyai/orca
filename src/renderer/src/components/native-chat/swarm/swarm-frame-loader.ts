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
  urls: Map<string, string>
  inFlight: Map<string, Promise<string | null>>
}

export function createSwarmFrameCache(): SwarmFrameCache {
  return { urls: new Map(), inFlight: new Map() }
}

export function clearSwarmFrameCache(cache: SwarmFrameCache): void {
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

  const promise = (async (): Promise<string | null> => {
    try {
      let offset = 0
      let mimeType: AntigravitySwarmFrameMimeType | null = null
      let totalBytes = 0
      const byteChunks: Uint8Array[] = []
      for (let step = 0; step < MAX_FRAME_CHUNKS; step += 1) {
        const res = await callRuntimeRpc<AntigravitySwarmReadFrameResult>(
          runtimeTarget,
          'antigravitySwarm.readFrame',
          { target, framePath, offset },
          { timeoutMs: RPC_TIMEOUT_MS }
        )
        if (!res.ok) {
          return null
        }
        mimeType = res.mimeType
        totalBytes = res.totalBytes
        if (step === 0 && res.complete) {
          const url = `data:${res.mimeType};base64,${res.base64}`
          rememberFrame(cache.urls, framePath, url)
          return url
        }
        const decoded = decodeBase64ToBytes(res.base64)
        byteChunks.push(decoded)
        offset = res.byteOffset + decoded.byteLength
        if (res.complete || offset >= totalBytes || decoded.byteLength === 0) {
          break
        }
      }
      if (!mimeType || byteChunks.length === 0) {
        return null
      }
      const combined = new Uint8Array(byteChunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
      let cursor = 0
      for (const chunk of byteChunks) {
        combined.set(chunk, cursor)
        cursor += chunk.byteLength
      }
      const url = `data:${mimeType};base64,${encodeBytesToBase64(combined)}`
      rememberFrame(cache.urls, framePath, url)
      return url
    } catch {
      return null
    } finally {
      cache.inFlight.delete(framePath)
    }
  })()

  cache.inFlight.set(framePath, promise)
  return promise
}
