import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { installFakeAppEnvironment } from '../../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { MOBILE_WEB_BUNDLE_METHODS } from './mobile-web-bundle'
import { MOBILE_WEB_BUNDLE_CHUNK_BYTES } from '#shared/mobile-web-bundle/bundle-rpc-contract'
import {
  computeMobileWebBundleId,
  mobileWebBundleBrotliPath,
  type MobileWebBundleAsset,
  type MobileWebBundleCatalog
} from '#shared/mobile-web-bundle/manifest-contract'
import { noClientBrowserPages } from '../../testing/no-client-browser-pages.test-fixtures'

export const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** Deterministic, varied bytes, so a read at the wrong offset cannot accidentally look right. */
export function mobileWebBundleFiller(byteLength: number, seed: number): Buffer {
  const bytes = Buffer.alloc(byteLength)
  for (let index = 0; index < byteLength; index++) {
    bytes[index] = (index * 31 + seed * 17) % 256
  }
  return bytes
}

/** `brotli` writes the asset's brotli copy and lists its length, as the shipped build does. */
export type SyntheticAsset = { path: string; bytes: Buffer; contentType: string; brotli?: boolean }

/** Use synthetic multi-chunk assets because the current builder emits smaller files and CI unit jobs do not build the bundle. */
function syntheticAssets(seed: number): SyntheticAsset[] {
  const script = mobileWebBundleFiller(MOBILE_WEB_BUNDLE_CHUNK_BYTES * 2 + 1024, seed)
  const stylesheet = mobileWebBundleFiller(MOBILE_WEB_BUNDLE_CHUNK_BYTES, seed + 1)
  const mark = Buffer.alloc(0)
  return [
    {
      path: 'index.html',
      bytes: mobileWebBundleFiller(640, seed + 2),
      contentType: 'text/html; charset=utf-8'
    },
    {
      path: `assets/${sha256Hex(script)}.js`,
      bytes: script,
      contentType: 'text/javascript; charset=utf-8'
    },
    { path: `assets/${sha256Hex(stylesheet)}.css`, bytes: stylesheet, contentType: 'text/css' },
    { path: `assets/${sha256Hex(mark)}.png`, bytes: mark, contentType: 'image/png' }
  ]
}

export type SyntheticMobileWebBundle = {
  root: string
  buildId: string
  assets: MobileWebBundleAsset[]
  catalogs: MobileWebBundleCatalog[]
}

export function writeSyntheticMobileWebBundle(
  root: string,
  seed: number,
  extraAssets: readonly SyntheticAsset[] = [],
  localeCatalogs: Readonly<Record<string, Record<string, unknown>>> = {}
): SyntheticMobileWebBundle {
  mkdirSync(join(root, 'assets'), { recursive: true })
  const catalogs = Object.entries(localeCatalogs).map(([locale, catalog]) => {
    const bytes = Buffer.from(JSON.stringify(catalog), 'utf8')
    const sha256 = sha256Hex(bytes)
    const path = `catalogs/${sha256}.json`
    mkdirSync(join(root, 'catalogs'), { recursive: true })
    writeFileSync(join(root, path), bytes)
    return { locale, path, sha256, byteLength: bytes.byteLength }
  })
  const written = [...syntheticAssets(seed), ...extraAssets]
  const copies = new Map<string, Buffer>()
  for (const asset of written) {
    writeFileSync(join(root, asset.path), asset.bytes)
    if (asset.brotli === true) {
      const copy = brotliCompressSync(asset.bytes)
      writeFileSync(join(root, mobileWebBundleBrotliPath(asset.path)), copy)
      copies.set(asset.path, copy)
    }
  }
  const assets = written
    .map((asset) => ({
      path: asset.path,
      sha256: sha256Hex(asset.bytes),
      byteLength: asset.bytes.byteLength,
      contentType: asset.contentType,
      ...(copies.has(asset.path) ? { brotliByteLength: copies.get(asset.path)?.byteLength } : {})
    }))
    .sort((left, right) => (left.path < right.path ? -1 : 1))
  const buildId = computeMobileWebBundleId(assets)
  writeFileSync(
    join(root, 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      buildId,
      desktopVersion: '1.4.200',
      minCompatibleRuntimeProtocolVersion: 2,
      runtimeProtocolVersion: 2,
      entrypoint: 'index.html',
      totalBytes: assets.reduce((total, asset) => total + asset.byteLength, 0),
      assets,
      routes: [],
      ...(catalogs.length === 0 ? {} : { catalogs })
    }),
    'utf8'
  )
  return { root, buildId, assets, catalogs }
}

/** Only the dispatcher reads this runtime; bundle methods read directly from this install. */
export function mobileWebBundleDispatcher(): RpcDispatcher {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: neither mobileWeb.bundle method takes a runtime argument, so the dispatcher reads only its id and its browser routing.
  const runtime = {
    parts: {
      host: {
        getRuntimeId: () => 'test-runtime'
      },
      browser: noClientBrowserPages
    }
  } as unknown as OrcaRuntimeService
  return new RpcDispatcher({ runtime, methods: MOBILE_WEB_BUNDLE_METHODS })
}

/** Install the app-path port, avoiding Electron in the runtime import graph; shared setup resets it before every test. */
export function installMobileWebBundleAppPath(appPath: string): void {
  installFakeAppEnvironment({ getAppPath: () => appPath, getPath: () => appPath })
}
