const { createHash } = require('node:crypto')
const {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync
} = require('node:fs')
const { extname, join } = require('node:path')

const SHARED_ASSETS_FILENAME = 'shared-assets.json'
const SAFE_RENDERER_FONT_BASENAME_RE = /^[A-Za-z0-9._-]+\.woff2$/

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

/**
 * Deduplicates byte-identical `.woff2` fonts shipped in both `app.asar.unpacked/out/renderer/assets/`
 * and `app.asar.unpacked/out/mobile-web/assets/` (such as SymbolsNerdFontMono-Regular.woff2).
 * Removes the duplicate in `out/mobile-web/assets/` and writes `out/mobile-web/shared-assets.json`
 * so mobile-web RPC delivery and orcad-template compaction read from the single renderer copy
 * with full SHA-256 verification.
 */
function deduplicatePackagedMobileWebFonts(resourcesDir) {
  const unpackedOutDir = join(resourcesDir, 'app.asar.unpacked', 'out')
  const rendererAssetsDir = join(unpackedOutDir, 'renderer', 'assets')
  const mobileWebDir = join(unpackedOutDir, 'mobile-web')
  const mobileAssetsDir = join(mobileWebDir, 'assets')
  if (!existsSync(rendererAssetsDir) || !existsSync(mobileAssetsDir)) {
    return { deduplicatedFiles: 0, savedBytes: 0, sharedAssets: {} }
  }

  const rendererFontByHash = new Map()
  for (const entry of readdirSync(rendererAssetsDir, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      extname(entry.name).toLowerCase() !== '.woff2' ||
      !SAFE_RENDERER_FONT_BASENAME_RE.test(entry.name)
    ) {
      continue
    }
    const fullPath = join(rendererAssetsDir, entry.name)
    const stat = lstatSync(fullPath)
    if (!stat.isFile() || stat.isSymbolicLink()) {
      continue
    }
    const digest = sha256File(fullPath)
    if (!rendererFontByHash.has(digest)) {
      rendererFontByHash.set(digest, entry.name)
    }
  }

  if (rendererFontByHash.size === 0) {
    return { deduplicatedFiles: 0, savedBytes: 0, sharedAssets: {} }
  }

  const sharedAssets = {}
  let deduplicatedFiles = 0
  let savedBytes = 0

  for (const entry of readdirSync(mobileAssetsDir, { withFileTypes: true })) {
    if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.woff2') {
      continue
    }
    const mobileFilePath = join(mobileAssetsDir, entry.name)
    const stat = lstatSync(mobileFilePath)
    if (!stat.isFile() || stat.isSymbolicLink()) {
      continue
    }
    // Never touch assets that have a precompressed .br sibling.
    if (existsSync(`${mobileFilePath}.br`)) {
      continue
    }
    const digest = sha256File(mobileFilePath)
    const rendererFontName = rendererFontByHash.get(digest)
    if (!rendererFontName) {
      continue
    }
    unlinkSync(mobileFilePath)
    sharedAssets[`assets/${entry.name}`] = `../renderer/assets/${rendererFontName}`
    deduplicatedFiles += 1
    savedBytes += stat.size
  }

  if (deduplicatedFiles > 0) {
    writeFileSync(
      join(mobileWebDir, SHARED_ASSETS_FILENAME),
      `${JSON.stringify(sharedAssets, null, 2)}\n`
    )
    console.log(
      `[deduplicate-packaged-mobile-web-fonts] OK — deduplicated ${deduplicatedFiles} font(s) ` +
        `(-${(savedBytes / (1024 * 1024)).toFixed(2)} MiB)`
    )
  }

  return { deduplicatedFiles, savedBytes, sharedAssets }
}

module.exports = {
  SHARED_ASSETS_FILENAME,
  deduplicatePackagedMobileWebFonts
}
