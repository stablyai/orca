import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD,
  MOBILE_WEB_BUNDLE_CHUNK_BYTES as RANGE_BYTES,
  MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD,
  MOBILE_WEB_BUNDLE_RANGE_METHOD,
  MobileWebBundleBrotliRangeResultSchema,
  MobileWebBundleRangeResultSchema,
  type MobileWebBundleRangeResult
} from '#shared/mobile-web-bundle/bundle-rpc-contract'
import {
  decodeMobileWebBundlePackFrame,
  MobileWebBundlePackEncoding,
  MobileWebBundlePackRecordReader,
  type MobileWebBundlePackRecord
} from '#shared/mobile-web-bundle/pack-stream-protocol'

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
})

function parseStreamedResponse(raw: string): {
  ok: boolean
  result?: unknown
  error?: { message: string }
} {
  const parsed: unknown = JSON.parse(raw)
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('ok' in parsed) ||
    typeof parsed.ok !== 'boolean'
  ) {
    throw new Error(`unexpected rpc response: ${raw}`)
  }
  const errorObj =
    'error' in parsed &&
    parsed.error &&
    typeof parsed.error === 'object' &&
    'message' in parsed.error &&
    typeof parsed.error.message === 'string'
      ? { message: parsed.error.message }
      : undefined
  return {
    ok: parsed.ok,
    result: 'result' in parsed ? parsed.result : undefined,
    error: errorObj
  }
}

describe('mobileWeb.bundle.packStream', () => {
  const SCRIPT: SyntheticAsset = (() => {
    const bytes = mobileWebBundleFiller(RANGE_BYTES * 3 + 512, 17)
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

  it('streams brotli and raw assets in ordered binary frames that unpack byte-for-byte', async () => {
    const events: unknown[] = []
    const binaryFrames: Uint8Array[] = []
    await dispatcher.dispatchStreaming(
      {
        id: 'pack-1',
        authToken: 'tok',
        method: MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD,
        params: {
          buildId: bundle.buildId,
          paths: [SCRIPT.path, INCOMPRESSIBLE.path],
          allowBrotli: true,
          streamId: 42
        }
      },
      (raw) => {
        const response = parseStreamedResponse(raw)
        if (!response.ok) {
          throw new Error(response.error?.message ?? 'pack stream failed')
        }
        events.push(response.result)
      },
      {
        sendBinary: (bytes) => {
          binaryFrames.push(new Uint8Array(bytes))
          return true
        }
      }
    )

    expect(events[0]).toEqual({
      type: 'start',
      streamId: 42,
      buildId: bundle.buildId,
      assetCount: 2
    })
    expect(events.at(-1)).toMatchObject({
      type: 'end',
      streamId: 42,
      assetCount: 2,
      totalFrames: binaryFrames.length
    })

    const reader = new MobileWebBundlePackRecordReader()
    const unpacked = new Map<string, MobileWebBundlePackRecord>()
    binaryFrames.forEach((raw, index) => {
      const frame = decodeMobileWebBundlePackFrame(raw)
      expect(frame).not.toBeNull()
      expect(frame?.streamId).toBe(42)
      expect(frame?.seq).toBe(index)
      reader.push(frame!.payload, (record) => unpacked.set(record.path, record))
    })
    reader.finish()

    const scriptRecord = unpacked.get(SCRIPT.path)!
    expect(scriptRecord.encoding).toBe(MobileWebBundlePackEncoding.Brotli)
    expect(brotliDecompressSync(scriptRecord.wireBytes).equals(SCRIPT.bytes)).toBe(true)

    const binRecord = unpacked.get(INCOMPRESSIBLE.path)!
    expect(binRecord.encoding).toBe(MobileWebBundlePackEncoding.Identity)
    expect(Buffer.from(binRecord.wireBytes).equals(INCOMPRESSIBLE.bytes)).toBe(true)
  })

  it('falls back to gzip or identity when allowBrotli is false and refuses without sendBinary', async () => {
    const binaryFrames: Uint8Array[] = []
    await dispatcher.dispatchStreaming(
      {
        id: 'pack-2',
        authToken: 'tok',
        method: MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD,
        params: {
          buildId: bundle.buildId,
          paths: [SCRIPT.path],
          allowBrotli: false,
          streamId: 7
        }
      },
      (raw) => {
        const response = parseStreamedResponse(raw)
        if (!response.ok) {
          throw new Error(response.error?.message ?? 'pack stream failed')
        }
      },
      {
        sendBinary: (bytes) => {
          binaryFrames.push(new Uint8Array(bytes))
          return true
        }
      }
    )
    const reader = new MobileWebBundlePackRecordReader()
    const records: MobileWebBundlePackRecord[] = []
    for (const raw of binaryFrames) {
      reader.push(decodeMobileWebBundlePackFrame(raw)!.payload, (rec) => records.push(rec))
    }
    reader.finish()
    expect(records).toHaveLength(1)
    expect(records[0]!.encoding).toBe(MobileWebBundlePackEncoding.Gzip)
    expect(gunzipSync(records[0]!.wireBytes).equals(SCRIPT.bytes)).toBe(true)

    const failures: ReturnType<typeof parseStreamedResponse>[] = []
    await dispatcher.dispatchStreaming(
      {
        id: 'pack-3',
        authToken: 'tok',
        method: MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD,
        params: {
          buildId: bundle.buildId,
          paths: [SCRIPT.path],
          allowBrotli: true,
          streamId: 8
        }
      },
      (raw) => failures.push(parseStreamedResponse(raw))
    )
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({
      ok: false,
      error: { message: 'mobile_web_bundle_unavailable' }
    })
  })
})
