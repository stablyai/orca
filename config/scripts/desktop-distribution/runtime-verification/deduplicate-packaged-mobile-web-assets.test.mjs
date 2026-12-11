import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  SHARED_ASSETS_FILENAME,
  deduplicatePackagedMobileWebAssets,
  readPackagedMobileWebSharedAssets
} = require('./deduplicate-packaged-mobile-web-assets.cjs')
const {
  isSafeOrcadPackagedCommonPath
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

describe('deduplicatePackagedMobileWebAssets', () => {
  let scratchDir

  afterEach(() => {
    if (scratchDir) {
      rmSync(scratchDir, { recursive: true, force: true })
      scratchDir = undefined
    }
  })

  it('deduplicates byte-identical static assets against renderer/assets and keeps unique or brotli assets', () => {
    scratchDir = mkdtempSync(join(tmpdir(), 'orca-dedupe-mobile-web-'))
    const unpackedOut = join(scratchDir, 'app.asar.unpacked', 'out')
    const mobileWebDir = join(unpackedOut, 'mobile-web')
    const mobileAssetsDir = join(mobileWebDir, 'assets')
    const rendererAssetsDir = join(unpackedOut, 'renderer', 'assets')
    mkdirSync(mobileAssetsDir, { recursive: true })
    mkdirSync(rendererAssetsDir, { recursive: true })

    const nerdFontBytes = Buffer.from('fake-nerd-font-woff2-payload')
    const nerdHash = sha256(nerdFontBytes)
    const nerdPath = `assets/${nerdHash.slice(0, 16)}.woff2`
    const uniqueFontBytes = Buffer.from('mobile-only-font-woff2')
    const uniqueHash = sha256(uniqueFontBytes)
    const uniquePath = `assets/${uniqueHash.slice(0, 16)}.woff2`
    const scriptBytes = Buffer.from('console.log(1)')
    const scriptHash = sha256(scriptBytes)
    const scriptPath = `assets/${scriptHash.slice(0, 16)}.js`

    writeFileSync(join(mobileWebDir, nerdPath), nerdFontBytes)
    writeFileSync(join(mobileWebDir, uniquePath), uniqueFontBytes)
    writeFileSync(join(mobileWebDir, `${scriptPath}.br`), Buffer.from('br-data'))
    writeFileSync(
      join(rendererAssetsDir, 'SymbolsNerdFontMono-Regular-abc123.woff2'),
      nerdFontBytes
    )

    const buildId = sha256(Buffer.from('test-build'))
    writeFileSync(
      join(mobileWebDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        buildId,
        assets: [
          {
            path: nerdPath,
            sha256: nerdHash,
            byteLength: nerdFontBytes.byteLength,
            contentType: 'font/woff2'
          },
          {
            path: uniquePath,
            sha256: uniqueHash,
            byteLength: uniqueFontBytes.byteLength,
            contentType: 'font/woff2'
          },
          {
            path: scriptPath,
            sha256: scriptHash,
            byteLength: scriptBytes.byteLength,
            brotliByteLength: 7,
            contentType: 'text/javascript; charset=utf-8'
          }
        ]
      })
    )

    const result = deduplicatePackagedMobileWebAssets(scratchDir)
    expect(result).toEqual({ deduplicatedCount: 1, savedBytes: nerdFontBytes.byteLength })
    expect(existsSync(join(mobileWebDir, nerdPath))).toBe(false)
    expect(existsSync(join(mobileWebDir, uniquePath))).toBe(true)
    expect(existsSync(join(mobileWebDir, `${scriptPath}.br`))).toBe(true)

    const map = JSON.parse(readFileSync(join(mobileWebDir, SHARED_ASSETS_FILENAME), 'utf8'))
    expect(map).toEqual({
      schemaVersion: 1,
      buildId,
      assets: {
        [nerdPath]: '../renderer/assets/SymbolsNerdFontMono-Regular-abc123.woff2'
      }
    })

    // Idempotent second call leaves shared-assets.json valid.
    expect(deduplicatePackagedMobileWebAssets(scratchDir)).toEqual({
      deduplicatedCount: 0,
      savedBytes: 0
    })

    // Shared path is accepted by orcad-template's packagedCommonPaths boundary.
    const sharedEntries = readPackagedMobileWebSharedAssets(mobileWebDir, buildId)
    const rendererFilename = sharedEntries.get(nerdPath)
    expect(rendererFilename).toBe('SymbolsNerdFontMono-Regular-abc123.woff2')
    expect(
      isSafeOrcadPackagedCommonPath(`app.asar.unpacked/out/renderer/assets/${rendererFilename}`)
    ).toBe(true)
  })

  it('rejects path-traversal targets in shared-assets.json', () => {
    scratchDir = mkdtempSync(join(tmpdir(), 'orca-dedupe-mobile-web-unsafe-'))
    writeFileSync(
      join(scratchDir, SHARED_ASSETS_FILENAME),
      JSON.stringify({
        schemaVersion: 1,
        buildId: 'abc',
        assets: {
          'assets/font.woff2': '../renderer/assets/../../secret.txt'
        }
      })
    )

    expect(() => readPackagedMobileWebSharedAssets(scratchDir, 'abc')).toThrow(/unsafe mapping/)
  })
})
