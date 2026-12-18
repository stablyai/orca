import { createHash } from 'node:crypto'
import { open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliDecompress, createBrotliDecompress } from 'node:zlib'
import { readFileHandleBytes } from '../../../../filesystem/local-file-io/local-regular-file-read'
import {
  mobileWebBundleBrotliPath,
  type MobileWebBundleAsset
} from '../../../../../shared/mobile-web-bundle/manifest-contract'

const brotliDecompressAsync = promisify(brotliDecompress)

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

// Include content-hash buildId so live dev rebuilds cannot reuse verdicts for previous bytes.
const verdicts = new Map<string, Promise<boolean>>()

/** Tests own the process, so they own the cache; nothing in the app may call this. */
export function resetMobileWebBundleAssetVerdictsForTests(): void {
  verdicts.clear()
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
  const verdict = hashAsset(root, asset)
  // Keep only a match: a package install may still be writing this build's files, and a failed read proves nothing.
  void verdict.then(
    (matches) => {
      if (!matches) {
        verdicts.delete(key)
      }
    },
    () => verdicts.delete(key)
  )
  verdicts.set(key, verdict)
  return verdict
}

async function hashAsset(root: string, asset: MobileWebBundleAsset): Promise<boolean> {
  let handle
  try {
    handle = await open(join(root, asset.path), 'r')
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
  length: number
): Promise<Buffer> {
  const wanted = Math.min(length, Math.max(0, asset.byteLength - offset))
  if (wanted === 0) {
    return Buffer.alloc(0)
  }
  // Use only the exact manifest member; its schema rejects absolute paths, backslashes and traversal.
  let handle
  try {
    handle = await open(join(root, asset.path), 'r')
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
    const bytes = await readFileHandleBytes(handle, offset, wanted)
    if (bytes.length !== wanted) {
      throw new Error(
        `short read of ${asset.path}: ${String(bytes.length)} of ${String(wanted)} bytes at ${String(offset)}`
      )
    }
    return bytes
  } finally {
    await handle.close()
  }
}
