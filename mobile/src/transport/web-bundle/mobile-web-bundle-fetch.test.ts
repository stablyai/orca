import { sha256 } from '@noble/hashes/sha256'
import { describe, expect, it, vi } from 'vitest'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import { createFakeGenerationFileSystem } from '../../mobile-web-shell/generations/generation-file-system-fake'
import { generationSeedUri } from '../../mobile-web-shell/generations/generation-seed-location'
import { createGenerationStore } from '../../mobile-web-shell/generations/generation-store'
import { deriveHostCacheKey } from '../../mobile-web-shell/generations/host-cache-key'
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

  it('is given up when its files hash but cannot be copied, so the retry fetches them', async () => {
    const { fs, seedUri } = await phoneWithSeed([seedEntry('FONT'), seedEntry('ICON')])
    const copyFile = async (from: string, to: string) =>
      from.startsWith(seedUri) ? Promise.reject(new Error('copy failed')) : fs.copyFile(from, to)
    const store = createGenerationStore({ fileSystem: { ...fs, copyFile }, seedUri })
    const host = bundleHost({ ...files, 'icon.webp': 'ICON' })
    const download = async () => {
      host.calls.length = 0
      const reusable = await store.openReusableAssets(HOST_KEY, host.manifest)
      const fetched = await fetchMobileWebBundle({ client: host.client, reusable })
      return store.commitGeneration(
        await store.stageGeneration(HOST_KEY, fetched, undefined, reusable)
      )
    }

    await expect(download()).rejects.toThrow('copy failed')
    const active = await download()

    expect(windowsRead(host.calls).sort()).toEqual(['font.woff2@0', 'icon.webp@0'])
    expect(await fs.readText(`${active.directory}/font.woff2`)).toBe('FONT')
    expect(await fs.readText(`${active.directory}/icon.webp`)).toBe('ICON')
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
})
