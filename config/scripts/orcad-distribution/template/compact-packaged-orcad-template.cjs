const { createHash } = require('node:crypto')
const {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} = require('node:fs')
const { extname, join } = require('node:path')
const {
  ORCAD_TEMPLATE_MANIFEST_FILENAME
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const { verifyPackagedOrcadTemplate } = require('./verify-packaged-orcad-template.cjs')
const {
  readPackagedMobileWebSharedAssets
} = require('../../desktop-distribution/runtime-verification/deduplicate-packaged-mobile-web-assets.cjs')

// Only deduplicate non-signable data/JS/web assets so post-afterPack macOS/Windows code signers never mutate shared files.
const NON_SIGNABLE_COMMON_EXTENSIONS = new Set([
  '.br',
  '.cjs',
  '.css',
  '.gif',
  '.html',
  '.jpeg',
  '.jpg',
  '.js',
  '.json',
  '.md',
  '.mjs',
  '.png',
  '.svg',
  '.txt',
  '.webp',
  '.woff2'
])
const EXECUTABLE_MAGICS = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'])

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function isExecutableBinary(path) {
  const fd = openSync(path, 'r')
  try {
    const header = Buffer.alloc(4)
    const n = readSync(fd, header, 0, 4, 0)
    if (n >= 2 && header[0] === 0x4d && header[1] === 0x5a) {
      return true // Windows PE ("MZ")
    }
    return n === 4 && EXECUTABLE_MAGICS.has(header.toString('hex'))
  } finally {
    closeSync(fd)
  }
}

function candidateResourcesRelPath(commonFilename, sharedMobileWebAssets) {
  if (!NON_SIGNABLE_COMMON_EXTENSIONS.has(extname(commonFilename).toLowerCase())) {
    return null
  }
  if (commonFilename.startsWith('out/mobile-web/')) {
    const assetRel = commonFilename.slice('out/mobile-web/'.length)
    const sharedRendererFilename = sharedMobileWebAssets.get(assetRel)
    if (sharedRendererFilename) {
      return `app.asar.unpacked/out/renderer/assets/${sharedRendererFilename}`
    }
    return `app.asar.unpacked/${commonFilename}`
  }
  if (commonFilename.startsWith('out/cli/')) {
    return `app.asar.unpacked/${commonFilename}`
  }
  if (commonFilename.startsWith('node_modules/')) {
    return commonFilename
  }
  return null
}

function pruneEmptyDirs(dir, rootDir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      pruneEmptyDirs(join(dir, entry.name), rootDir)
    }
  }
  if (dir !== rootDir && readdirSync(dir).length === 0) {
    rmdirSync(dir)
  }
}

/**
 * Deduplicates byte-identical common files (`out/mobile-web/**`, `out/cli/**`, `node_modules/**`)
 * in the desktop's copy of `orcad-template` against `Resources/`. Only regular, non-symlink files
 * whose SHA-256 matches the template manifest are shared.
 */
function compactPackagedOrcadTemplate(resourcesDir) {
  const templateDir = join(resourcesDir, 'orcad-template')
  const manifestPath = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
  verifyPackagedOrcadTemplate(resourcesDir)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const sharedMobileWebAssets = readPackagedMobileWebSharedAssets(
    join(resourcesDir, 'app.asar.unpacked', 'out', 'mobile-web')
  )

  const packagedCommonPaths = { ...manifest.packagedCommonPaths }
  let removedBytes = 0
  let removedCount = 0
  for (const [filename, expectedHash] of Object.entries(manifest.commonSha256 ?? {})) {
    if (Object.hasOwn(packagedCommonPaths, filename)) {
      continue
    }
    const sharedRel = candidateResourcesRelPath(filename, sharedMobileWebAssets)
    if (!sharedRel) {
      continue
    }
    const sharedPath = join(resourcesDir, ...sharedRel.split('/'))
    if (!existsSync(sharedPath)) {
      continue
    }
    const metadata = lstatSync(sharedPath)
    if (!metadata.isFile() || metadata.isSymbolicLink() || isExecutableBinary(sharedPath)) {
      continue
    }
    if (sha256(sharedPath) !== expectedHash) {
      continue
    }
    const duplicate = join(templateDir, ...filename.split('/'))
    if (!existsSync(duplicate)) {
      continue
    }
    removedBytes += lstatSync(duplicate).size
    unlinkSync(duplicate)
    packagedCommonPaths[filename] = sharedRel
    removedCount += 1
  }

  if (removedCount > 0) {
    // packagedCommonPaths needs schemaVersion >= 5; verify derives standalone from 6, so never downgrade it.
    manifest.schemaVersion = Math.max(manifest.schemaVersion ?? 3, 5)
    manifest.packagedCommonPaths = packagedCommonPaths
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    pruneEmptyDirs(templateDir, templateDir)
  }
  verifyPackagedOrcadTemplate(resourcesDir)
  if (removedCount > 0) {
    console.log(
      `[compact-packaged-orcad-template] OK — deduplicated ${removedCount} common file(s) (-${(removedBytes / (1024 * 1024)).toFixed(2)} MiB)`
    )
  }
  return removedBytes
}

module.exports = {
  compactPackagedOrcadTemplate
}
