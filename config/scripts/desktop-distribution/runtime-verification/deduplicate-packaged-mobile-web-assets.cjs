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
const RENDERER_ASSET_TARGET_PREFIX = '../renderer/assets/'
// Only deduplicate immutable binary/media assets; brotli-compressed JS/HTML have no raw on-disk copy.
const DEDUPLICABLE_EXTENSIONS = new Set([
  '.gif',
  '.jpeg',
  '.jpg',
  '.png',
  '.svg',
  '.webp',
  '.woff2'
])

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function isFlatFilename(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0') &&
    !name.includes(':')
  )
}

function parseRendererSharedAssetFilename(target) {
  if (typeof target !== 'string' || !target.startsWith(RENDERER_ASSET_TARGET_PREFIX)) {
    return null
  }
  const filename = target.slice(RENDERER_ASSET_TARGET_PREFIX.length)
  return isFlatFilename(filename) ? filename : null
}

function isSafeMobileWebAssetPath(assetPath) {
  if (typeof assetPath !== 'string' || !assetPath.startsWith('assets/')) {
    return false
  }
  return isFlatFilename(assetPath.slice('assets/'.length))
}

function isRegularNonSymlinkFile(filePath) {
  if (!existsSync(filePath)) {
    return false
  }
  const metadata = lstatSync(filePath)
  return metadata.isFile() && !metadata.isSymbolicLink()
}

/** Reads validated `shared-assets.json` entries as `assetPath -> rendererAssetFilename`. */
function readPackagedMobileWebSharedAssets(mobileWebDir, expectedBuildId = null) {
  const mapPath = join(mobileWebDir, SHARED_ASSETS_FILENAME)
  if (!isRegularNonSymlinkFile(mapPath)) {
    return new Map()
  }
  const parsed = JSON.parse(readFileSync(mapPath, 'utf8'))
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    parsed.schemaVersion !== 1 ||
    typeof parsed.buildId !== 'string' ||
    (expectedBuildId !== null && parsed.buildId !== expectedBuildId) ||
    typeof parsed.assets !== 'object' ||
    parsed.assets === null ||
    Array.isArray(parsed.assets)
  ) {
    throw new Error(`[deduplicate-packaged-mobile-web-assets] invalid ${mapPath}`)
  }
  const entries = new Map()
  for (const [assetPath, target] of Object.entries(parsed.assets)) {
    const filename = parseRendererSharedAssetFilename(target)
    if (!isSafeMobileWebAssetPath(assetPath) || !filename) {
      throw new Error(
        `[deduplicate-packaged-mobile-web-assets] unsafe mapping ${assetPath} -> ${String(target)}`
      )
    }
    entries.set(assetPath, filename)
  }
  return entries
}

/**
 * Deduplicates byte-identical unpacked static assets in `out/mobile-web/assets/` against
 * `out/renderer/assets/` (e.g. Symbols Nerd Font Mono, KaTeX fonts, mascot outfit sheets)
 * and records their mapping in `out/mobile-web/shared-assets.json`.
 */
function deduplicatePackagedMobileWebAssets(resourcesDir) {
  const unpackedOutDir = join(resourcesDir, 'app.asar.unpacked', 'out')
  const mobileWebDir = join(unpackedOutDir, 'mobile-web')
  const manifestPath = join(mobileWebDir, 'manifest.json')
  const rendererAssetsDir = join(unpackedOutDir, 'renderer', 'assets')
  if (!existsSync(manifestPath) || !existsSync(rendererAssetsDir)) {
    return { deduplicatedCount: 0, savedBytes: 0 }
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const existingShared = readPackagedMobileWebSharedAssets(mobileWebDir, manifest.buildId)
  const candidates = []
  const candidateSizes = new Set()

  for (const asset of manifest.assets ?? []) {
    if (
      asset.brotliByteLength !== undefined ||
      !isSafeMobileWebAssetPath(asset.path) ||
      !DEDUPLICABLE_EXTENSIONS.has(extname(asset.path).toLowerCase())
    ) {
      continue
    }
    const mobileAssetPath = join(mobileWebDir, ...asset.path.split('/'))
    if (!isRegularNonSymlinkFile(mobileAssetPath)) {
      continue
    }
    candidates.push({ asset, mobileAssetPath })
    candidateSizes.add(asset.byteLength)
  }

  const rendererBySha256 = new Map()
  if (candidateSizes.size > 0) {
    for (const filename of readdirSync(rendererAssetsDir).sort()) {
      if (!isFlatFilename(filename)) {
        continue
      }
      const rendererFilePath = join(rendererAssetsDir, filename)
      const metadata = lstatSync(rendererFilePath)
      if (!metadata.isFile() || metadata.isSymbolicLink() || !candidateSizes.has(metadata.size)) {
        continue
      }
      const digest = sha256File(rendererFilePath)
      if (!rendererBySha256.has(digest)) {
        rendererBySha256.set(digest, filename)
      }
    }
  }

  const sharedAssets = new Map(existingShared)
  let deduplicatedCount = 0
  let savedBytes = 0

  for (const { asset, mobileAssetPath } of candidates) {
    const rendererFilename = rendererBySha256.get(asset.sha256)
    if (!rendererFilename) {
      continue
    }
    if (sha256File(mobileAssetPath) !== asset.sha256) {
      continue
    }
    unlinkSync(mobileAssetPath)
    sharedAssets.set(asset.path, rendererFilename)
    deduplicatedCount += 1
    savedBytes += asset.byteLength
  }

  if (sharedAssets.size > 0) {
    const assetByPath = new Map((manifest.assets ?? []).map((asset) => [asset.path, asset]))
    const serializedAssets = {}
    for (const [assetPath, rendererFilename] of [...sharedAssets.entries()].sort(([a], [b]) =>
      a.localeCompare(b)
    )) {
      const asset = assetByPath.get(assetPath)
      const rendererFilePath = join(rendererAssetsDir, rendererFilename)
      if (
        !asset ||
        !isRegularNonSymlinkFile(rendererFilePath) ||
        sha256File(rendererFilePath) !== asset.sha256
      ) {
        throw new Error(
          `[deduplicate-packaged-mobile-web-assets] shared target ${rendererFilename} failed verification for ${assetPath}`
        )
      }
      serializedAssets[assetPath] = `${RENDERER_ASSET_TARGET_PREFIX}${rendererFilename}`
    }
    writeFileSync(
      join(mobileWebDir, SHARED_ASSETS_FILENAME),
      `${JSON.stringify({ schemaVersion: 1, buildId: manifest.buildId, assets: serializedAssets }, null, 2)}\n`
    )
  }

  if (deduplicatedCount > 0) {
    console.log(
      `[deduplicate-packaged-mobile-web-assets] OK — deduplicated ${deduplicatedCount} asset(s) (-${(savedBytes / (1024 * 1024)).toFixed(2)} MiB)`
    )
  }
  return { deduplicatedCount, savedBytes }
}

module.exports = {
  RENDERER_ASSET_TARGET_PREFIX,
  SHARED_ASSETS_FILENAME,
  deduplicatePackagedMobileWebAssets,
  parseRendererSharedAssetFilename,
  readPackagedMobileWebSharedAssets
}
