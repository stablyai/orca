const { createHash } = require('node:crypto')
const {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} = require('node:fs')
const { join } = require('node:path')
const {
  ORCAD_TEMPLATE_MANIFEST_FILENAME
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const { verifyPackagedOrcadTemplate } = require('./verify-packaged-orcad-template.cjs')

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function candidateResourcesRelPath(commonFilename) {
  if (commonFilename.startsWith('out/mobile-web/') || commonFilename.startsWith('out/cli/')) {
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

  const packagedCommonPaths = { ...manifest.packagedCommonPaths }
  let removedBytes = 0
  let removedCount = 0
  for (const [filename, expectedHash] of Object.entries(manifest.commonSha256 ?? {})) {
    if (Object.hasOwn(packagedCommonPaths, filename)) {
      continue
    }
    const sharedRel = candidateResourcesRelPath(filename)
    if (!sharedRel) {
      continue
    }
    const sharedPath = join(resourcesDir, ...sharedRel.split('/'))
    if (!existsSync(sharedPath)) {
      continue
    }
    const metadata = lstatSync(sharedPath)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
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
    manifest.schemaVersion = 5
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
