import { sha256 } from '@noble/hashes/sha256'
import { describe, expect, it, vi } from 'vitest'
import {
  MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES,
  MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD
} from '../../../../src/shared/mobile-web-bundle/bundle-rpc-contract'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import {
  decodeMobileWebBundlePackFrame,
  encodeMobileWebBundlePackFrame,
  encodeMobileWebBundlePackRecordHeader,
  MobileWebBundlePackEncoding
} from '../../../../src/shared/mobile-web-bundle/pack-stream-protocol'
import {
  encodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../src/shared/terminal/stream/terminal-stream-protocol'
import { createFakeGenerationFileSystem } from '../../mobile-web-shell/generations/generation-file-system-fake'
import { createGenerationStore } from '../../mobile-web-shell/generations/generation-store'
import { deriveHostCacheKey } from '../../mobile-web-shell/generations/host-cache-key'
import { MobileRelayRpcStreams } from '../relay/mobile-relay-rpc-streams'
import { fetchMobileWebBundle } from './mobile-web-bundle-fetch'
import { MobileWebBundleFetchError } from './mobile-web-bundle-fetch-refusal'

import type { RpcClient } from '../rpc/rpc-client-contract'
import type { RpcResponse } from '../rpc/rpc-wire-types'

// Hashed before it resolves, as the native module's synchronous digest is.
vi.mock('expo-crypto', async () => {
  const { sha256: hash } = await import('@noble/hashes/sha256')
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digest: async (_algorithm: string, data: Uint8Array) => hash(data).buffer
  }
})

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

type HostCall = { method: string; params: unknown }

type HostOptions = {
  chunkBytes?: number
  buildId?: string
  intercept?: (call: HostCall) => unknown
  onInFlight?: (inFlight: number) => void
  catalogs?: readonly string[]
}

/** Box first, so params that are not an object read as absent instead of throwing. */
function paramField(params: unknown, key: string): unknown {
  const boxed: Record<string, unknown> = Object(params)
  return boxed[key]
}

function bundleHost(files: Record<string, string>, options: HostOptions = {}) {
  const chunkBytes = options.chunkBytes ?? 4
  const bytes = new Map(Object.entries(files).map(([path, text]) => [path, bytesOf(text)]))
  const assets = [...bytes.entries()]
    .map(([path, content]) => ({
      path,
      sha256: toHex(sha256(content)),
      byteLength: content.byteLength,
      contentType: 'text/plain',
      ...(options.catalogs?.includes(path) ? { kind: 'catalog' } : {})
    }))
    .sort((left, right) => (left.path < right.path ? -1 : 1))
  // Derive fixture ids from final asset lists unless the test explicitly selects a mismatch.
  const buildId = options.buildId ?? computeMobileWebBundleId(assets)
  const manifest = {
    schemaVersion: 1,
    buildId,
    desktopVersion: '1.4.200',
    minCompatibleRuntimeProtocolVersion: 2,
    runtimeProtocolVersion: 2,
    entrypoint: assets[0]!.path,
    totalBytes: assets.reduce((total, entry) => total + entry.byteLength, 0),
    assets
  }
  const calls: HostCall[] = []
  let inFlight = 0

  const answer = (method: string, params: unknown): unknown => {
    if (method === 'mobileWeb.bundle.manifest') {
      return { manifest, chunkBytes }
    }
    const path = String(paramField(params, 'path'))
    const offset = Number(paramField(params, 'offset'))
    const content = bytes.get(path)!
    const slice = content.subarray(offset, offset + chunkBytes)
    return {
      buildId,
      path,
      offset,
      assetByteLength: content.byteLength,
      sha256: toHex(sha256(content)),
      dataBase64: encodeBase64(slice),
      eof: offset + slice.byteLength >= content.byteLength
    }
  }

  const client: RpcClient = {
    sendRequest: vi.fn(async (method: string, params?: unknown): Promise<RpcResponse> => {
      const call: HostCall = { method, params: params ?? {} }
      calls.push(call)
      inFlight += 1
      options.onInFlight?.(inFlight)
      try {
        await new Promise((resolve) => setTimeout(resolve, 0))
        const replaced = options.intercept?.(call)
        const result = replaced === undefined ? answer(method, call.params) : replaced
        if (result instanceof Error) {
          return {
            id: 'rpc-1',
            ok: false,
            error: { code: 'invalid_argument', message: result.message },
            _meta: { runtimeId: 'runtime-1' }
          }
        }
        return { id: 'rpc-1', ok: true, result, _meta: { runtimeId: 'runtime-1' } }
      } finally {
        inFlight -= 1
      }
    }),
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  return { client, calls, manifest }
}

async function refusalOf(failed: Promise<unknown>): Promise<string | null> {
  const error = await failed.then(
    () => null,
    (thrown: unknown) => thrown
  )
  return error instanceof MobileWebBundleFetchError ? error.refusal : null
}

describe('fetchMobileWebBundle', () => {
  it('fails when a reassembled asset does not hash to the manifest entry', async () => {
    const host = bundleHost(
      { 'index.html': 'abcdef' },
      {
        chunkBytes: 3,
        intercept: (call) =>
          call.method === 'mobileWeb.bundle.chunk' && paramField(call.params, 'offset') === 3
            ? {
                buildId: host.manifest.buildId,
                path: 'index.html',
                offset: 3,
                assetByteLength: 6,
                sha256: toHex(sha256(bytesOf('abcdef'))),
                dataBase64: encodeBase64(bytesOf('XYZ')),
                eof: true
              }
            : undefined
      }
    )

    const failed = fetchMobileWebBundle({ client: host.client })
    await expect(failed).rejects.toThrow(/index\.html hashed [0-9a-f]{64}, not/)
    expect(await refusalOf(failed)).toBe('asset-checksum-mismatch')
  })

  it('reads only what a failed fetch of the same build did not verify', async () => {
    const store = createGenerationStore({ fileSystem: createFakeGenerationFileSystem() })
    const hostKey = deriveHostCacheKey('host-a')
    let linkUp = false
    const host = bundleHost(
      { 'a.txt': 'aaaaaaaa', 'b.txt': 'bb' },
      {
        intercept: (call) =>
          !linkUp && paramField(call.params, 'path') === 'b.txt' ? new Error('link cut') : undefined
      }
    )
    const fetchBuild = async () =>
      fetchMobileWebBundle({
        client: host.client,
        reusable: await store.openReusableAssets(hostKey, host.manifest)
      })

    await expect(fetchBuild()).rejects.toThrow('link cut')
    linkUp = true
    host.calls.length = 0
    const fetched = await fetchBuild()

    expect(fetched.reused).toEqual(['a.txt'])
    expect(host.calls.map((call) => paramField(call.params, 'path') ?? call.method)).toEqual([
      'mobileWeb.bundle.manifest',
      'b.txt'
    ])
  })

  it('unpacks assets streamed across arbitrary mid-header and mid-payload binary frames', async () => {
    const files: Record<string, string> = {
      'index.html': 'hello packed world',
      'app.js': 'console.log(1234567890)'
    }
    const host = bundleHost(files, {
      intercept: (call) =>
        call.method === 'mobileWeb.bundle.manifest'
          ? {
              manifest: host.manifest,
              chunkBytes: 4,
              packFrameBytes: MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES
            }
          : undefined
    })

    host.client.subscribe = vi.fn((method, params, onData, options) => {
      expect(method).toBe(MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD)
      const streamId = Number(paramField(params, 'streamId'))
      const rawPaths = paramField(params, 'paths')
      const paths = Array.isArray(rawPaths) ? rawPaths.map(String) : []
      queueMicrotask(() => {
        onData({
          type: 'start',
          streamId,
          buildId: host.manifest.buildId,
          assetCount: paths.length
        })
        const parts: Uint8Array[] = []
        for (const path of paths) {
          const raw = bytesOf(files[path] ?? '')
          parts.push(
            encodeMobileWebBundlePackRecordHeader({
              path,
              encoding: MobileWebBundlePackEncoding.Identity,
              rawByteLength: raw.byteLength,
              wireByteLength: raw.byteLength
            }),
            raw
          )
        }
        const total = parts.reduce((sum, p) => sum + p.byteLength, 0)
        const blob = new Uint8Array(total)
        let offset = 0
        for (const p of parts) {
          blob.set(p, offset)
          offset += p.byteLength
        }
        // Slice at 7-byte boundaries so record headers and bodies both split across frames.
        let seq = 0
        for (let i = 0; i < blob.byteLength; i += 7) {
          const encoded = encodeMobileWebBundlePackFrame({
            streamId,
            seq,
            payload: blob.subarray(i, i + 7)
          })
          options?.onPackStreamFrame?.(decodeMobileWebBundlePackFrame(encoded)!)
          seq += 1
        }
        onData({
          type: 'end',
          streamId,
          assetCount: paths.length,
          totalFrames: seq,
          totalWireBytes: blob.byteLength
        })
      })
      return () => {}
    })

    const progressEvents: { receivedBytes: number; totalBytes: number }[] = []
    const fetched = await fetchMobileWebBundle({
      client: host.client,
      onProgress: (p) =>
        progressEvents.push({ receivedBytes: p.receivedBytes, totalBytes: p.totalBytes })
    })
    expect(new TextDecoder().decode(fetched.assets.get('index.html'))).toBe(files['index.html'])
    expect(new TextDecoder().decode(fetched.assets.get('app.js'))).toBe(files['app.js'])
    expect(progressEvents.at(-1)).toEqual({
      receivedBytes: host.manifest.totalBytes,
      totalBytes: host.manifest.totalBytes
    })
    // Only the manifest RPC ran; zero per-asset chunk/range RPCs were needed.
    expect(host.calls.map((c) => c.method)).toEqual(['mobileWeb.bundle.manifest'])
  })

  it('does not overwrite or remove an active relay terminal listener sharing pack streamId 1', async () => {
    let nextId = 0
    const sent: { id: string; method: string }[] = []
    const streams = new MobileRelayRpcStreams({
      nextId: () => String(++nextId),
      sendFrame: (frame) => {
        sent.push({ id: frame.id, method: frame.method })
        return true
      },
      waitForConnected: async () => {}
    })

    const terminalEvents: unknown[] = []
    streams.subscribe('terminal.subscribe', { terminalId: 'term-1' }, (e) => terminalEvents.push(e))
    await Promise.resolve()
    const termReqId = sent[0]!.id
    streams.handleResponse({
      id: termReqId,
      ok: true,
      streaming: true,
      result: { type: 'subscribed', streamId: 1 }
    })

    const packFrames: number[] = []
    streams.subscribe(
      MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD,
      { buildId: 'b1', streamId: 1, paths: ['index.html'], allowBrotli: true },
      () => {},
      { onPackStreamFrame: (frame) => packFrames.push(frame.seq) }
    )
    await Promise.resolve()
    const packReqId = sent[1]!.id
    streams.handleResponse({
      id: packReqId,
      ok: true,
      streaming: true,
      result: { type: 'start', streamId: 1, buildId: 'b1', assetCount: 1 }
    })
    streams.handleBinary(
      encodeMobileWebBundlePackFrame({ streamId: 1, seq: 0, payload: new Uint8Array([1, 2]) })
    )
    streams.handleResponse({
      id: packReqId,
      ok: true,
      streaming: true,
      result: { type: 'end', streamId: 1, assetCount: 1, totalFrames: 1, totalWireBytes: 2 }
    })

    // Terminal binary output for streamId 1 must still reach terminalEvents after pack completion.
    streams.handleBinary(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Output,
        streamId: 1,
        seq: 1,
        payload: bytesOf('ok')
      })
    )
    expect(packFrames).toEqual([0])
    expect(terminalEvents).toContainEqual(expect.objectContaining({ type: 'data', chunk: 'ok' }))
  })

  it('falls back to range/chunk reads when host refuses packStream as method_not_found', async () => {
    const host = bundleHost(
      { 'index.html': 'fallback' },
      {
        intercept: (call) =>
          call.method === 'mobileWeb.bundle.manifest'
            ? {
                manifest: host.manifest,
                chunkBytes: 4,
                packFrameBytes: MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES
              }
            : undefined
      }
    )
    host.client.subscribe = vi.fn((_method, _params, onData) => {
      queueMicrotask(() => {
        onData({
          type: 'error',
          message: 'method_not_found',
          error: { code: 'method_not_found', message: 'method_not_found' }
        })
      })
      return () => {}
    })

    const fetched = await fetchMobileWebBundle({ client: host.client })
    expect(new TextDecoder().decode(fetched.assets.get('index.html'))).toBe('fallback')
    expect(host.calls.some((c) => c.method === 'mobileWeb.bundle.chunk')).toBe(true)
  })

  it('falls back to range/chunk reads when a live packStream stalls before frame 0', async () => {
    vi.useFakeTimers()
    try {
      const host = bundleHost(
        { 'index.html': 'slow-link' },
        {
          intercept: (call) =>
            call.method === 'mobileWeb.bundle.manifest'
              ? {
                  manifest: host.manifest,
                  chunkBytes: 4,
                  packFrameBytes: MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES
                }
              : undefined
        }
      )
      host.client.subscribe = vi.fn(() => () => {})

      const pending = fetchMobileWebBundle({ client: host.client })
      await vi.advanceTimersByTimeAsync(31_000)
      const fetched = await pending
      expect(new TextDecoder().decode(fetched.assets.get('index.html'))).toBe('slow-link')
      expect(host.calls.some((c) => c.method === 'mobileWeb.bundle.chunk')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
