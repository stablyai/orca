import { sha256 } from '@noble/hashes/sha256'
import { describe, expect, it, vi } from 'vitest'
import {
  MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES,
  MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD
} from '#shared/mobile-web-bundle/bundle-rpc-contract'
import { computeMobileWebBundleId } from '#shared/mobile-web-bundle/manifest-contract'
import {
  decodeMobileWebBundlePackFrame,
  encodeMobileWebBundlePackFrame,
  encodeMobileWebBundlePackRecordHeader,
  MobileWebBundlePackEncoding
} from '#shared/mobile-web-bundle/pack-stream-protocol'
import {
  encodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '#shared/terminal/stream/terminal-stream-protocol'
import { createFakeGenerationFileSystem } from '../../mobile-web-shell/generations/generation-file-system-fake'
import { generationSeedUri } from '../../mobile-web-shell/generations/generation-seed-location'
import { fetchAndStageGeneration } from '../../mobile-web-shell/generations/generation-download'
import { createGenerationStore } from '../../mobile-web-shell/generations/generation-store'
import { deriveHostCacheKey } from '../../mobile-web-shell/generations/host-cache-key'
import { MobileRelayRpcStreams } from '../relay/mobile-relay-rpc-streams'
import { fetchMobileWebBundle } from './mobile-web-bundle-fetch'
import { MobileWebBundleFetchError } from './mobile-web-bundle-fetch-refusal'
import { createHostPartialWindows } from './mobile-web-bundle-partial-windows'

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

const device = vi.hoisted(() => ({ OS: 'ios' }))
vi.mock('react-native', () => ({ Platform: device }))
vi.mock('expo-file-system', () => ({
  Directory: class {},
  File: class {},
  Paths: { bundle: { uri: 'file:///app/' } }
}))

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

const HOST_KEY = deriveHostCacheKey('host-a')

/** A phone whose app ships `seed`; each entry's bytes can differ from what its name promises. */
async function phoneWithSeed(seed: readonly { sha256: string; bytes: Uint8Array }[] | null) {
  const fs = createFakeGenerationFileSystem()
  const seedUri = `${fs.rootUri}/app-seed`
  if (seed !== null) {
    const assets = seed.map(({ sha256: hash, bytes }) => ({
      sha256: hash,
      byteLength: bytes.byteLength
    }))
    await fs.writeText(`${seedUri}/seed.json`, JSON.stringify({ assets }))
    for (const { sha256: hash, bytes } of seed) {
      await fs.writeBytes(`${seedUri}/${hash}`, bytes)
    }
  }
  return { fs, seedUri, store: createGenerationStore({ fileSystem: fs, seedUri }) }
}

const seedEntry = (promised: string, actual = promised) => ({
  sha256: toHex(sha256(bytesOf(promised))),
  bytes: bytesOf(actual)
})

const windowsRead = (calls: readonly HostCall[]): string[] =>
  calls
    .filter((call) => call.method === 'mobileWeb.bundle.chunk')
    .map(
      (call) =>
        `${String(paramField(call.params, 'path'))}@${String(paramField(call.params, 'offset'))}`
    )

// These hosts serve raw chunks and no range grid, as the oldest supported desktops do.
describe('the seed the app ships', () => {
  const files = { 'font.woff2': 'FONT', 'index.html': 'page' }
  const everything = ['font.woff2@0', 'index.html@0']

  it.each([
    ['supplies an asset the manifest lists', [seedEntry('FONT')], ['index.html@0']],
    ['is ignored for a hash the manifest does not list', [seedEntry('OLD!')], everything],
    ['is not used when its bytes are damaged', [seedEntry('FONT', 'BAD!')], everything],
    ['may be missing', null, everything]
  ])('%s', async (_name, seed, expected) => {
    const { fs, store } = await phoneWithSeed(seed)
    const host = bundleHost(files)
    const reusable = await store.openReusableAssets(HOST_KEY, host.manifest)
    const fetched = await fetchMobileWebBundle({ client: host.client, reusable })
    const active = await store.commitGeneration(
      await store.stageGeneration(HOST_KEY, fetched, undefined, reusable)
    )

    expect(windowsRead(host.calls).sort()).toEqual(expected)
    expect(await fs.readText(`${active.directory}/font.woff2`)).toBe('FONT')
    expect(await fs.readText(`${active.directory}/index.html`)).toBe('page')
  })

  it('stages nothing when a seed file changes after its check', async () => {
    const { fs, seedUri, store } = await phoneWithSeed([seedEntry('FONT')])
    const host = bundleHost(files)
    const reusable = await store.openReusableAssets(HOST_KEY, host.manifest)
    const fetched = await fetchMobileWebBundle({ client: host.client, reusable })
    await fs.writeBytes(`${seedUri}/${seedEntry('FONT').sha256}`, bytesOf('EVIL'))

    await expect(store.stageGeneration(HOST_KEY, fetched, undefined, reusable)).rejects.toThrow(
      'does not match the manifest'
    )
    expect(await store.readActiveGeneration(HOST_KEY)).toBeNull()
  })

  it.each([
    ['ios', ['index.html@0'], true],
    ['android', everything, false]
  ])('on %s is read only where it is turned on', async (os, expected, looksUp) => {
    device.OS = os
    const { fs } = await phoneWithSeed(null)
    for (const location of [
      'file:///app/OrcaMobileWebSeed.bundle/mobile-web-seed',
      'asset:///mobile-web-seed'
    ]) {
      const { sha256: hash, bytes } = seedEntry('FONT')
      const assets = [{ sha256: hash, byteLength: bytes.byteLength }]
      await fs.writeText(`${location}/seed.json`, JSON.stringify({ assets }))
      await fs.writeBytes(`${location}/${hash}`, bytes)
    }
    const touched: string[] = []
    const noting =
      <Rest extends unknown[], T>(run: (uri: string, ...rest: Rest) => Promise<T>) =>
      (uri: string, ...rest: Rest): Promise<T> => {
        touched.push(uri)
        return run(uri, ...rest)
      }
    const store = createGenerationStore({
      fileSystem: {
        ...fs,
        readText: noting(fs.readText),
        fileSize: noting(fs.fileSize),
        sha256: noting(fs.sha256),
        copyFile: noting(fs.copyFile)
      },
      seedUri: generationSeedUri()
    })
    const host = bundleHost(files)
    const reusable = await store.openReusableAssets(HOST_KEY, host.manifest)
    const fetched = await fetchMobileWebBundle({ client: host.client, reusable })
    const active = await store.commitGeneration(
      await store.stageGeneration(HOST_KEY, fetched, undefined, reusable)
    )

    expect(windowsRead(host.calls).sort()).toEqual(expected)
    expect(touched.some((uri) => uri.includes('mobile-web-seed'))).toBe(looksUp)
    expect(await fs.readText(`${active.directory}/font.woff2`)).toBe('FONT')
  })

  it.each([
    ['a listed file is gone', (hash: string) => hash, null],
    ['its index is garbled', () => 'seed.json', '{"assets":[{']
  ])('is not used when %s', async (_name, fileOf, replacement) => {
    const { fs, seedUri, store } = await phoneWithSeed([seedEntry('FONT')])
    const target = `${seedUri}/${fileOf(seedEntry('FONT').sha256)}`
    await (replacement === null ? fs.delete(target) : fs.writeText(target, replacement))
    const host = bundleHost(files)
    const staged = await fetchAndStageGeneration({
      store,
      hostKey: HOST_KEY,
      manifest: host.manifest,
      fetch: (reusable) => fetchMobileWebBundle({ client: host.client, reusable })
    })

    expect(windowsRead(host.calls).sort()).toEqual(everything)
    expect(await fs.readText(`${staged.directory}/font.woff2`)).toBe('FONT')
  })

  it('is given up when its files cannot be copied, and the same attempt fetches them', async () => {
    const { fs, seedUri } = await phoneWithSeed([seedEntry('FONT'), seedEntry('ICON')])
    const copyFile = async (from: string, to: string) =>
      from.startsWith(seedUri) ? Promise.reject(new Error('copy failed')) : fs.copyFile(from, to)
    const store = createGenerationStore({ fileSystem: { ...fs, copyFile }, seedUri })
    const host = bundleHost({ ...files, 'icon.webp': 'ICON' })
    const active = await store.commitGeneration(
      await fetchAndStageGeneration({
        store,
        hostKey: HOST_KEY,
        manifest: host.manifest,
        fetch: (reusable) => fetchMobileWebBundle({ client: host.client, reusable })
      })
    )

    expect(windowsRead(host.calls).sort()).toEqual([...everything, 'icon.webp@0'].sort())
    expect(await fs.readText(`${active.directory}/font.woff2`)).toBe('FONT')
    expect(await fs.readText(`${active.directory}/icon.webp`)).toBe('ICON')
  })

  it('is given up for every download that had planned on it, not only the one that failed', async () => {
    const { fs, seedUri } = await phoneWithSeed([seedEntry('FONT')])
    const copyFile = async (from: string, to: string) =>
      from.startsWith(seedUri) ? Promise.reject(new Error('copy failed')) : fs.copyFile(from, to)
    const store = createGenerationStore({ fileSystem: { ...fs, copyFile }, seedUri })
    const bothPlanned = Promise.withResolvers<void>()
    let planned = 0
    const download = (hostKey: string) => {
      const host = bundleHost(files)
      return fetchAndStageGeneration({
        store,
        hostKey,
        manifest: host.manifest,
        fetch: async (reusable) => {
          const fetched = await fetchMobileWebBundle({ client: host.client, reusable })
          if (++planned === 2) {
            bothPlanned.resolve()
          }
          await bothPlanned.promise
          return fetched
        }
      })
    }

    const staged = await Promise.all([download(HOST_KEY), download('0'.repeat(HOST_KEY.length))])
    for (const { directory } of staged) {
      expect(await fs.readText(`${directory}/font.woff2`)).toBe('FONT')
    }
  })
})

describe('unfinished windows', () => {
  it('are freed when no fetch takes them within ten minutes', () => {
    vi.useFakeTimers()
    try {
      const asset = { path: 'a.js', sha256: 'a'.repeat(64), byteLength: 8, contentType: 'text/js' }
      const hosts = createHostPartialWindows()
      const windows = hosts.of(HOST_KEY, 'build')
      const partial = { whole: new Uint8Array(8), received: new Set([0]) }

      windows.put(asset, 4, partial)
      vi.advanceTimersByTime(9 * 60_000)
      expect(windows.take(asset, 8, 4)).toBe(partial)
      expect(vi.getTimerCount()).toBe(0)

      // The first one's ten minutes end while the second still has nine left.
      const second = { whole: new Uint8Array(8), received: new Set([4]) }
      windows.put(asset, 4, second)
      vi.advanceTimersByTime(9 * 60_000)
      expect(windows.take(asset, 8, 4)).toBe(second)

      windows.put(asset, 4, { whole: new Uint8Array(8), received: new Set([0]) })
      vi.advanceTimersByTime(10 * 60_000)
      expect(windows.take(asset, 8, 4)).toBeUndefined()

      windows.put(asset, 4, partial)
      hosts.of(HOST_KEY, 'newer build')
      windows.put(asset, 4, partial)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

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
      { 'a.txt': 'aa', 'b.txt': 'bbbb' },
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

  it('resumes an unfinished asset by window, and refetches it whole when it does not hash', async () => {
    const store = createGenerationStore({ fileSystem: createFakeGenerationFileSystem() })
    const text = 'aaaabbbbccccddddeeeeffff'
    let link: 'cut' | 'corrupt' | 'up' = 'cut'
    const host = bundleHost(
      { 'big.js': text },
      {
        intercept: (call) => {
          if (link === 'up' || paramField(call.params, 'offset') !== 20) {
            return undefined
          }
          return link === 'cut'
            ? new Error('link cut')
            : {
                buildId: host.manifest.buildId,
                path: 'big.js',
                offset: 20,
                assetByteLength: 24,
                sha256: toHex(sha256(bytesOf(text))),
                dataBase64: encodeBase64(bytesOf('XXXX')),
                eof: true
              }
        }
      }
    )
    const progress: { receivedBytes: number; totalBytes: number }[] = []
    const fetchBuild = async () => {
      host.calls.length = 0
      progress.length = 0
      return fetchMobileWebBundle({
        client: host.client,
        onProgress: (step) => progress.push(step),
        reusable: await store.openReusableAssets(HOST_KEY, host.manifest)
      })
    }

    await expect(fetchBuild()).rejects.toThrow('link cut')
    link = 'corrupt'
    expect(await refusalOf(fetchBuild())).toBe('asset-checksum-mismatch')
    expect(windowsRead(host.calls)).toEqual(['big.js@20'])
    expect(progress.at(0)).toMatchObject({ receivedBytes: 20, totalBytes: 24 })

    link = 'up'
    const fetched = await fetchBuild()
    expect(windowsRead(host.calls)).toHaveLength(6)
    expect(new TextDecoder().decode(fetched.assets.get('big.js'))).toBe(text)
  })

  it('reads only the rest of a file by window when a pack stream was cut inside it', async () => {
    const store = createGenerationStore({ fileSystem: createFakeGenerationFileSystem() })
    const files = { 'big.js': 'aaaabbbbccccddddeeeeffff', 'small.js': 'tiny' }
    const host = bundleHost(files)
    const opened = {
      manifest: host.manifest,
      chunkBytes: 4,
      packFrameBytes: MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES
    }
    const streamed: unknown[] = []
    // Ten of big.js's 24 bytes arrive, then the stream fails; a later stream sends small.js whole.
    host.client.subscribe = vi.fn((_method, params, onData, options) => {
      const streamId = Number(paramField(params, 'streamId'))
      const paths = paramField(params, 'paths')
      streamed.push(paths)
      const cut = streamed.length === 1
      const [path, text] = cut ? ['big.js', files['big.js']] : ['small.js', files['small.js']]
      const header = encodeMobileWebBundlePackRecordHeader({
        path,
        encoding: MobileWebBundlePackEncoding.Identity,
        rawByteLength: text.length,
        wireByteLength: text.length
      })
      const payload = new Uint8Array([...header, ...bytesOf(text).subarray(0, cut ? 10 : 4)])
      queueMicrotask(() => {
        options?.onPackStreamFrame?.({ streamId, seq: 0, payload })
        onData(
          cut
            ? { type: 'error', message: 'link cut' }
            : { type: 'end', streamId, assetCount: 1, totalFrames: 1, totalWireBytes: 0 }
        )
      })
      return () => {}
    })
    const progress: { receivedBytes: number; totalBytes: number }[] = []
    const fetchBuild = async () =>
      fetchMobileWebBundle({
        client: host.client,
        opened,
        onProgress: (step) => progress.push(step),
        reusable: await store.openReusableAssets(HOST_KEY, host.manifest)
      })

    await expect(fetchBuild()).rejects.toThrow('link cut')
    expect(windowsRead(host.calls)).toEqual([])
    progress.length = 0
    const fetched = await fetchBuild()

    expect(windowsRead(host.calls)).toEqual(['big.js@8', 'big.js@12', 'big.js@16', 'big.js@20'])
    expect(streamed).toEqual([['big.js', 'small.js'], ['small.js']])
    expect(progress.at(0)).toMatchObject({ receivedBytes: 8, totalBytes: 28 })
    expect(progress.at(-1)).toMatchObject({ receivedBytes: 28, totalBytes: 28 })
    expect(new TextDecoder().decode(fetched.assets.get('big.js'))).toBe(files['big.js'])
    expect(new TextDecoder().decode(fetched.assets.get('small.js'))).toBe(files['small.js'])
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
