import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD,
  MOBILE_WEB_BUNDLE_CHUNK_BYTES as RANGE_BYTES,
  MOBILE_WEB_BUNDLE_RANGE_METHOD,
  MobileWebBundleBrotliRangeResultSchema,
  MobileWebBundleRangeResultSchema,
  type MobileWebBundleRangeResult
} from '../../../../../shared/mobile-web-bundle/bundle-rpc-contract'

import type { RpcResponse } from '../../core'
import type { RpcDispatcher } from '../../dispatcher'

import { resetMobileWebBundleAssetVerdictsForTests } from './mobile-web-bundle-asset-reader'
import { resetMobileWebBundleReadAdmissionForTests } from './mobile-web-bundle-read-admission'
import {
  installMobileWebBundleAppPath,
  mobileWebBundleDispatcher,
  mobileWebBundleFiller,
  sha256Hex,
  writeSyntheticMobileWebBundle,
  type SyntheticAsset,
  type SyntheticMobileWebBundle
} from './mobile-web-bundle.test-fixture'

let scratch: string
let dispatcher: RpcDispatcher

async function call(method: string, params?: unknown): Promise<RpcResponse> {
  return dispatcher.dispatch({ id: 'req', authToken: 'tok', method, params })
}

function range(params: unknown): Promise<RpcResponse> {
  return call(MOBILE_WEB_BUNDLE_RANGE_METHOD, params)
}

function body(response: RpcResponse): MobileWebBundleRangeResult {
  if (!response.ok) {
    throw new Error(`range failed: ${response.error.message}`)
  }
  return MobileWebBundleRangeResultSchema.parse(response.result)
}

function decoded(result: MobileWebBundleRangeResult): Buffer {
  const wire = Buffer.from(result.dataBase64, 'base64')
  return result.encoding === 'gzip' ? gunzipSync(wire) : wire
}

// Period-256 filler compresses by two orders of magnitude; random bytes do not compress at all.
const COMPRESSIBLE: SyntheticAsset = (() => {
  const bytes = mobileWebBundleFiller(RANGE_BYTES * 2 + 777, 11)
  return { path: `assets/${sha256Hex(bytes)}.js`, bytes, contentType: 'text/javascript' }
})()
const INCOMPRESSIBLE: SyntheticAsset = (() => {
  const bytes = randomBytes(RANGE_BYTES + 4096)
  return { path: `assets/${sha256Hex(bytes)}.bin`, bytes, contentType: 'application/octet-stream' }
})()

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'orca-mobile-web-bundle-range-'))
  installMobileWebBundleAppPath(scratch)
  resetMobileWebBundleAssetVerdictsForTests()
  resetMobileWebBundleReadAdmissionForTests()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  dispatcher = mobileWebBundleDispatcher()
})

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('mobileWeb.bundle.range on an install that carries a bundle', () => {
  let bundle: SyntheticMobileWebBundle

  beforeEach(() => {
    bundle = writeSyntheticMobileWebBundle(join(scratch, 'out', 'mobile-web'), 1, [
      COMPRESSIBLE,
      INCOMPRESSIBLE
    ])
  })

  it('pages every asset back byte for byte on the range grid, each reply a strict result', async () => {
    for (const asset of bundle.assets) {
      const pieces: Buffer[] = []
      let calls = 0
      for (let offset = 0; ; offset += RANGE_BYTES) {
        const result = body(await range({ buildId: bundle.buildId, path: asset.path, offset }))
        calls++
        expect(result).toMatchObject({
          buildId: bundle.buildId,
          path: asset.path,
          offset,
          assetByteLength: asset.byteLength,
          sha256: asset.sha256
        })
        expect(decoded(result).byteLength).toBe(Math.min(RANGE_BYTES, asset.byteLength - offset))
        expect(result.eof).toBe(offset + RANGE_BYTES >= asset.byteLength)
        pieces.push(decoded(result))
        if (result.eof) {
          break
        }
      }
      expect(sha256Hex(Buffer.concat(pieces))).toBe(asset.sha256)
      expect(calls).toBe(Math.max(1, Math.ceil(asset.byteLength / RANGE_BYTES)))
    }
  })

  it('gzips a compressible range, and the gzip decodes to exactly that range', async () => {
    const result = body(
      await range({
        buildId: bundle.buildId,
        path: COMPRESSIBLE.path,
        offset: RANGE_BYTES
      })
    )

    expect(result.encoding).toBe('gzip')
    expect(Buffer.from(result.dataBase64, 'base64').byteLength).toBeLessThan(RANGE_BYTES / 10)
    expect(decoded(result).equals(COMPRESSIBLE.bytes.subarray(RANGE_BYTES, RANGE_BYTES * 2))).toBe(
      true
    )
    expect(result.eof).toBe(false)
  })

  it('sends identity for a range gzip would not shrink', async () => {
    const result = body(
      await range({ buildId: bundle.buildId, path: INCOMPRESSIBLE.path, offset: 0 })
    )

    expect(result.encoding).toBe('identity')
    expect(
      Buffer.from(result.dataBase64, 'base64').equals(INCOMPRESSIBLE.bytes.subarray(0, RANGE_BYTES))
    ).toBe(true)
  })
})

describe('mobileWeb.bundle.brotliRange', () => {
  // Base64 text shrinks only to about 3/4, so its copy spans several windows.
  const SCRIPT: SyntheticAsset = (() => {
    const bytes = Buffer.from(randomBytes(RANGE_BYTES * 2).toString('base64'))
    return {
      path: `assets/${sha256Hex(bytes)}.js`,
      bytes,
      contentType: 'text/javascript',
      brotli: true
    }
  })()
  let bundle: SyntheticMobileWebBundle

  beforeEach(() => {
    bundle = writeSyntheticMobileWebBundle(join(scratch, 'out', 'mobile-web'), 1, [
      SCRIPT,
      INCOMPRESSIBLE
    ])
  })

  it('pages the brotli copy on the range grid, and the pages inflate to the asset', async () => {
    const entry = bundle.assets.find((asset) => asset.path === SCRIPT.path)
    const copyLength = entry?.brotliByteLength ?? 0
    expect(copyLength).toBeGreaterThan(0)
    const pieces: Buffer[] = []
    for (let offset = 0; ; offset += RANGE_BYTES) {
      const response = await call(MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD, {
        buildId: bundle.buildId,
        path: SCRIPT.path,
        offset
      })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      const result = MobileWebBundleBrotliRangeResultSchema.parse(response.result)
      expect(result).toMatchObject({
        path: SCRIPT.path,
        offset,
        assetByteLength: SCRIPT.bytes.byteLength,
        sha256: sha256Hex(SCRIPT.bytes),
        eof: offset + RANGE_BYTES >= copyLength
      })
      pieces.push(Buffer.from(result.dataBase64, 'base64'))
      if (result.eof) {
        break
      }
    }
    expect(pieces.length).toBe(Math.ceil(copyLength / RANGE_BYTES))
    expect(pieces.length).toBeGreaterThan(1)
    expect(Buffer.concat(pieces).byteLength).toBe(copyLength)
    expect(brotliDecompressSync(Buffer.concat(pieces)).equals(SCRIPT.bytes)).toBe(true)
  })

  it('refuses an asset the manifest gives no brotli copy', async () => {
    const response = await call(MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD, {
      buildId: bundle.buildId,
      path: INCOMPRESSIBLE.path,
      offset: 0
    })

    expect(response.ok).toBe(false)
    expect(response.ok ? null : response.error.message).toBe('mobile_web_bundle_asset_unknown')
  })
})

describe('mobileWeb.bundle.range with deduplicated renderer-shared assets', () => {
  const SHARED_FONT_BYTES = randomBytes(RANGE_BYTES + 1024)
  const SHARED_FONT: SyntheticAsset = {
    path: `assets/${sha256Hex(SHARED_FONT_BYTES).slice(0, 16)}.woff2`,
    bytes: SHARED_FONT_BYTES,
    contentType: 'font/woff2'
  }

  it('serves a deduplicated asset via shared-assets.json, rejects traversal, and recovers across rebuilds/transient writes', async () => {
    const mobileWebDir = join(scratch, 'out', 'mobile-web')
    const rendererAssetsDir = join(scratch, 'out', 'renderer', 'assets')
    mkdirSync(rendererAssetsDir, { recursive: true })
    const bundleV1 = writeSyntheticMobileWebBundle(mobileWebDir, 1, [SHARED_FONT])

    // Remove mobile-web copy and place byte-identical file in out/renderer/assets/.
    rmSync(join(mobileWebDir, SHARED_FONT.path))
    writeFileSync(join(rendererAssetsDir, 'SymbolsNerdFontMono-v1.woff2'), SHARED_FONT_BYTES)

    // 1. Transient corrupt shared-assets.json fails cleanly and is NOT permanently cached.
    writeFileSync(join(mobileWebDir, 'shared-assets.json'), '{"schemaVersion":1,', 'utf8')
    const failedDuringWrite = await range({
      buildId: bundleV1.buildId,
      path: SHARED_FONT.path,
      offset: 0
    })
    expect(failedDuringWrite.ok).toBe(false)
    expect(failedDuringWrite.ok ? null : failedDuringWrite.error.message).toBe(
      'mobile_web_bundle_asset_changed'
    )

    // 2. Traversal target in shared-assets.json is rejected.
    writeFileSync(join(scratch, 'out', 'secret.woff2'), SHARED_FONT_BYTES)
    writeFileSync(
      join(mobileWebDir, 'shared-assets.json'),
      JSON.stringify({
        schemaVersion: 1,
        buildId: bundleV1.buildId,
        assets: { [SHARED_FONT.path]: '../renderer/assets/../../secret.woff2' }
      }),
      'utf8'
    )
    const traversal = await range({
      buildId: bundleV1.buildId,
      path: SHARED_FONT.path,
      offset: 0
    })
    expect(traversal.ok).toBe(false)
    expect(traversal.ok ? null : traversal.error.message).toBe('mobile_web_bundle_asset_changed')

    // 3. Valid shared-assets.json recovers on the next request and serves exact bytes.
    writeFileSync(
      join(mobileWebDir, 'shared-assets.json'),
      JSON.stringify({
        schemaVersion: 1,
        buildId: bundleV1.buildId,
        assets: { [SHARED_FONT.path]: '../renderer/assets/SymbolsNerdFontMono-v1.woff2' }
      }),
      'utf8'
    )
    const piecesV1: Buffer[] = []
    for (let offset = 0; ; offset += RANGE_BYTES) {
      const result = body(
        await range({ buildId: bundleV1.buildId, path: SHARED_FONT.path, offset })
      )
      piecesV1.push(decoded(result))
      if (result.eof) {
        break
      }
    }
    expect(Buffer.concat(piecesV1).equals(SHARED_FONT_BYTES)).toBe(true)

    // 4. In-place upgrade replaces manifest + shared-assets.json at the same root with a new buildId and font.
    const fontV2Bytes = randomBytes(4096)
    const fontV2: SyntheticAsset = {
      path: `assets/${sha256Hex(fontV2Bytes).slice(0, 16)}.woff2`,
      bytes: fontV2Bytes,
      contentType: 'font/woff2'
    }
    const bundleV2 = writeSyntheticMobileWebBundle(mobileWebDir, 2, [fontV2])
    rmSync(join(mobileWebDir, fontV2.path))
    writeFileSync(join(rendererAssetsDir, 'SymbolsNerdFontMono-v2.woff2'), fontV2Bytes)
    writeFileSync(
      join(mobileWebDir, 'shared-assets.json'),
      JSON.stringify({
        schemaVersion: 1,
        buildId: bundleV2.buildId,
        assets: { [fontV2.path]: '../renderer/assets/SymbolsNerdFontMono-v2.woff2' }
      }),
      'utf8'
    )

    const resultV2 = body(await range({ buildId: bundleV2.buildId, path: fontV2.path, offset: 0 }))
    expect(decoded(resultV2).equals(fontV2Bytes)).toBe(true)

    // 5. Same-build in-place upgrade moves an already-verified asset into shared-assets.json;
    // the stale cached map is evicted on miss so the next request reloads and re-verifies it.
    const extraFontBytes = randomBytes(4096)
    const extraFont: SyntheticAsset = {
      path: `assets/${sha256Hex(extraFontBytes).slice(0, 16)}.woff2`,
      bytes: extraFontBytes,
      contentType: 'font/woff2'
    }
    const bundleV3 = writeSyntheticMobileWebBundle(mobileWebDir, 3, [fontV2, extraFont])
    rmSync(join(mobileWebDir, fontV2.path))
    writeFileSync(
      join(mobileWebDir, 'shared-assets.json'),
      JSON.stringify({
        schemaVersion: 1,
        buildId: bundleV3.buildId,
        assets: { [fontV2.path]: '../renderer/assets/SymbolsNerdFontMono-v2.woff2' }
      }),
      'utf8'
    )
    // Prime both sharedAssetMaps (without extraFont) and verdicts (for extraFont on disk).
    expect(
      decoded(
        body(await range({ buildId: bundleV3.buildId, path: fontV2.path, offset: 0 }))
      ).equals(fontV2Bytes)
    ).toBe(true)
    expect(
      decoded(
        body(await range({ buildId: bundleV3.buildId, path: extraFont.path, offset: 0 }))
      ).equals(extraFontBytes)
    ).toBe(true)

    // Now move extraFont into renderer/assets and add it to shared-assets.json under the SAME buildId.
    rmSync(join(mobileWebDir, extraFont.path))
    writeFileSync(join(rendererAssetsDir, 'ExtraFont-v3.woff2'), extraFontBytes)
    writeFileSync(
      join(mobileWebDir, 'shared-assets.json'),
      JSON.stringify({
        schemaVersion: 1,
        buildId: bundleV3.buildId,
        assets: {
          [fontV2.path]: '../renderer/assets/SymbolsNerdFontMono-v2.woff2',
          [extraFont.path]: '../renderer/assets/ExtraFont-v3.woff2'
        }
      }),
      'utf8'
    )
    const staleMiss = await range({ buildId: bundleV3.buildId, path: extraFont.path, offset: 0 })
    expect(staleMiss.ok).toBe(false)
    expect(staleMiss.ok ? null : staleMiss.error.message).toBe('mobile_web_bundle_asset_changed')

    const recovered = body(
      await range({ buildId: bundleV3.buildId, path: extraFont.path, offset: 0 })
    )
    expect(decoded(recovered).equals(extraFontBytes)).toBe(true)
  })
})
