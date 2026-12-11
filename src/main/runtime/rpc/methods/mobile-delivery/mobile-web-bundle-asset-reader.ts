import { createHash } from 'node:crypto'
import { open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliDecompress, createBrotliDecompress } from 'node:zlib'
import {
  mobileWebBundleBrotliPath,
  type MobileWebBundleAsset
} from '../../../../../shared/mobile-web-bundle/manifest-contract'

const brotliDecompressAsync = promisify(brotliDecompress)
const SHARED_ASSETS_FILENAME = 'shared-assets.json'
const RENDERER_ASSET_TARGET_PREFIX = '../renderer/assets/'

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

// Include content-hash buildId so live dev rebuilds cannot reuse verdicts for previous bytes.
const verdicts = new Map<string, Promise<boolean>>()
// Keyed by `${root}\0${buildId}` so in-place package upgrades reload new shared-assets.json maps; failed reads are evicted.
const sharedAssetMaps = new Map<string, Promise<Map<string, string> | null>>()

/** Tests own the process, so they own the cache; nothing in the app may call this. */
export function resetMobileWebBundleAssetVerdictsForTests(): void {
  verdicts.clear()
  sharedAssetMaps.clear()
}

function parseSharedRendererFilename(target: unknown): string | null {
  if (typeof target !== 'string' || !target.startsWith(RENDERER_ASSET_TARGET_PREFIX)) {
    return null
  }
  const filename = target.slice(RENDERER_ASSET_TARGET_PREFIX.length)
  if (
    filename.length === 0 ||
    filename === '.' ||
    filename === '..' ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('\0') ||
    filename.includes(':')
  ) {
    return null
  }
  return filename
}

function evictSharedAssetMapsForRoot(root: string): void {
  const prefix = `${root}\0`
  for (const key of sharedAssetMaps.keys()) {
    if (key.startsWith(prefix)) {
      sharedAssetMaps.delete(key)
    }
  }
}

function loadSharedAssetMap(root: string, buildId: string): Promise<Map<string, string> | null> {
  const key = `${root}\0${buildId}`
  const cached = sharedAssetMaps.get(key)
  if (cached) {
    return cached
  }
  const load = (async (): Promise<Map<string, string> | null> => {
    const raw = await readFile(join(root, SHARED_ASSETS_FILENAME), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('schemaVersion' in parsed) ||
      parsed.schemaVersion !== 1 ||
      !('buildId' in parsed) ||
      parsed.buildId !== buildId ||
      !('assets' in parsed) ||
      typeof parsed.assets !== 'object' ||
      parsed.assets === null ||
      Array.isArray(parsed.assets)
    ) {
      return null
    }
    const entries = new Map<string, string>()
    for (const [assetPath, target] of Object.entries(parsed.assets)) {
      const filename = parseSharedRendererFilename(target)
      if (assetPath.startsWith('assets/') && filename !== null) {
        entries.set(assetPath, filename)
      }
    }
    return entries
  })().catch(() => null)

  // Drop stale build maps for this root, and never retain failed/stale loads so retries recover after in-place installs.
  evictSharedAssetMapsForRoot(root)
  sharedAssetMaps.set(key, load)
  void load.then((map) => {
    if (map === null && sharedAssetMaps.get(key) === load) {
      sharedAssetMaps.delete(key)
    }
  })
  return load
}

async function resolveSharedAssetPath(
  root: string,
  buildId: string,
  assetPath: string
): Promise<string | null> {
  const map = await loadSharedAssetMap(root, buildId)
  const filename = map?.get(assetPath)
  return filename ? join(root, '..', 'renderer', 'assets', filename) : null
}

/** Cache one passing asset hash verdict per build; store the pending promise before await so concurrent readers share the hash. */
export function verifyMobileWebBundleAsset(
  root: string,
  buildId: string,
  asset: MobileWebBundleAsset
): Promise<boolean> {
  const key = `${buildId} ${asset.path}`
  const cached = verdicts.get(key)
  if (cached) {
    return cached
  }
  const verdict = hashAsset(root, buildId, asset)
  // Keep only a match: a package install may still be writing this build's files, and a failed read proves nothing.
  void verdict.then(
    (matches) => {
      if (!matches) {
        verdicts.delete(key)
        sharedAssetMaps.delete(`${root}\0${buildId}`)
      }
    },
    () => {
      verdicts.delete(key)
      sharedAssetMaps.delete(`${root}\0${buildId}`)
    }
  )
  verdicts.set(key, verdict)
  return verdict
}

async function openMobileWebAssetFile(
  root: string,
  assetPath: string,
  buildId?: string
): Promise<Awaited<ReturnType<typeof open>>> {
  try {
    return await open(join(root, assetPath), 'r')
  } catch (error) {
    if (!isEnoent(error) || !buildId) {
      throw error
    }
    const sharedPath = await resolveSharedAssetPath(root, buildId, assetPath)
    if (!sharedPath) {
      sharedAssetMaps.delete(`${root}\0${buildId}`)
      verdicts.delete(`${buildId} ${assetPath}`)
      throw error
    }
    try {
      return await open(sharedPath, 'r')
    } catch (sharedError) {
      if (isEnoent(sharedError)) {
        sharedAssetMaps.delete(`${root}\0${buildId}`)
        verdicts.delete(`${buildId} ${assetPath}`)
      }
      throw sharedError
    }
  }
}

async function hashAsset(
  root: string,
  buildId: string,
  asset: MobileWebBundleAsset
): Promise<boolean> {
  let handle
  try {
    handle = await openMobileWebAssetFile(
      root,
      asset.path,
      asset.brotliByteLength === undefined ? buildId : undefined
    )
  } catch (error) {
    if (isEnoent(error) && asset.brotliByteLength !== undefined) {
      return hashBrotliAsset(root, asset)
    }
    throw error
  }
  try {
    const hash = createHash('sha256')
    // Stream assets (up to 10 MiB) to bound main-process memory.
    for await (const block of handle.createReadStream({ autoClose: false })) {
      hash.update(block)
    }
    return hash.digest('hex') === asset.sha256
  } finally {
    await handle.close()
  }
}

async function hashBrotliAsset(root: string, asset: MobileWebBundleAsset): Promise<boolean> {
  const handle = await open(join(root, mobileWebBundleBrotliPath(asset.path)), 'r')
  try {
    const hash = createHash('sha256')
    const inflated = handle.createReadStream({ autoClose: false }).pipe(createBrotliDecompress())
    for await (const block of inflated) {
      hash.update(block)
    }
    return hash.digest('hex') === asset.sha256
  } finally {
    await handle.close()
  }
}

/** Fill a manifest-bounded window; early EOF means asset-changed, never a short page. Packaged bundles are unpacked, so positional reads need no file cache (#27976). */
export async function readMobileWebBundleAssetWindow(
  root: string,
  asset: Pick<MobileWebBundleAsset, 'path' | 'byteLength' | 'brotliByteLength'>,
  offset: number,
  length: number,
  buildId?: string
): Promise<Buffer> {
  const wanted = Math.min(length, Math.max(0, asset.byteLength - offset))
  const buffer = Buffer.alloc(wanted)
  if (wanted === 0) {
    return buffer
  }
  // Use only the exact manifest member; its schema rejects absolute paths, backslashes and traversal.
  let handle
  try {
    handle = await openMobileWebAssetFile(
      root,
      asset.path,
      asset.brotliByteLength === undefined ? buildId : undefined
    )
  } catch (error) {
    if (isEnoent(error) && asset.brotliByteLength !== undefined) {
      const compressed = await readFile(join(root, mobileWebBundleBrotliPath(asset.path)))
      const inflated = await brotliDecompressAsync(compressed)
      if (inflated.byteLength < offset + wanted) {
        throw new Error(
          `short inflated read of ${asset.path}: ${String(inflated.byteLength)} of ${String(offset + wanted)} bytes`
        )
      }
      return inflated.subarray(offset, offset + wanted)
    }
    throw error
  }
  try {
    const filled = await fillMobileWebBundleReadWindow(handle, buffer, wanted, offset)
    if (filled !== wanted) {
      throw new Error(
        `short read of ${asset.path}: ${String(filled)} of ${String(wanted)} bytes at ${String(offset)}`
      )
    }
    return buffer
  } finally {
    await handle.close()
  }
}

/** Keep the positional reader structural for tests; importing relay's equivalent would pull its dispatcher graph into the runtime bundle. */
type PositionalReader = {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number
  ): Promise<{ bytesRead: number }>
}

/** Fill the window across short reads; only a zero-byte read proves early EOF. */
export async function fillMobileWebBundleReadWindow(
  reader: PositionalReader,
  buffer: Buffer,
  wanted: number,
  offset: number
): Promise<number> {
  let filled = 0
  while (filled < wanted) {
    const { bytesRead } = await reader.read(buffer, filled, wanted - filled, offset + filled)
    if (bytesRead === 0) {
      break
    }
    filled += bytesRead
  }
  return filled
}
