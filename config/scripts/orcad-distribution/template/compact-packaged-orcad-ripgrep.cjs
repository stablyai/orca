const { createHash } = require('node:crypto')
const { existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const {
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  orcadRipgrepArtifact,
  orcadTemplatePackagedRipgrep
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const { verifyPackagedOrcadTemplate } = require('./verify-packaged-orcad-template.cjs')

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Only compact the desktop's copy; the qualified template artifact remains self-contained. */
function compactPackagedOrcadRipgrep(resourcesDir) {
  const templateDir = join(resourcesDir, 'orcad-template')
  const manifestPath = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
  verifyPackagedOrcadTemplate(resourcesDir)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  let removedBytes = 0
  let compactedDarwin = false
  for (const [target, entry] of Object.entries(manifest.targets)) {
    if (entry.packagedRipgrep) {
      continue
    }
    const filename = orcadRipgrepArtifact(target)
    const shared = join(resourcesDir, ...filename.split('/'))
    if (!existsSync(shared)) {
      continue
    }
    const metadata = lstatSync(shared)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Packaged ripgrep must be a regular file: ${shared}`)
    }
    // A different desktop binary remains separate; only byte-identical payloads may share storage.
    if (sha256(shared) !== entry.files[filename]) {
      continue
    }
    const duplicate = join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target, ...filename.split('/'))
    if (!existsSync(duplicate)) {
      continue
    }
    removedBytes += lstatSync(duplicate).size
    unlinkSync(duplicate)
    entry.packagedRipgrep = true
    if (target.startsWith('darwin-')) {
      compactedDarwin = true
    }
  }
  if (removedBytes > 0) {
    manifest.schemaVersion = Math.max(manifest.schemaVersion ?? 3, compactedDarwin ? 5 : 4)
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  }
  verifyPackagedOrcadTemplate(resourcesDir)
  return removedBytes
}

/** Reseal shared darwin ripgrep binaries after macOS codesigning rewrites them. */
function resealSignedDarwinPackagedRipgrep(resourcesDir) {
  const templateDir = join(resourcesDir, 'orcad-template')
  const manifestPath = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  let updated = false
  for (const [target, entry] of Object.entries(manifest.targets)) {
    const filename = orcadTemplatePackagedRipgrep(
      manifest.schemaVersion,
      target,
      entry.packagedRipgrep
    )
    if (filename?.startsWith('ripgrep/darwin-')) {
      entry.files[filename] = sha256(join(resourcesDir, ...filename.split('/')))
      updated = true
    }
  }
  if (updated) {
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  }
}

/** Reseal only shared binaries explicitly returned by the Windows signer. */
function resealSignedPackagedRipgrep(resourcesDir, signedResourcePaths) {
  const templateDir = join(resourcesDir, 'orcad-template')
  const manifestPath = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const signed = new Set(signedResourcePaths)
  for (const [target, entry] of Object.entries(manifest.targets)) {
    const filename = orcadTemplatePackagedRipgrep(
      manifest.schemaVersion,
      target,
      entry.packagedRipgrep
    )
    if (filename?.startsWith('ripgrep/win32-') && signed.has(filename)) {
      entry.files[filename] = sha256(join(resourcesDir, ...filename.split('/')))
    }
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

module.exports = {
  compactPackagedOrcadRipgrep,
  resealSignedDarwinPackagedRipgrep,
  resealSignedPackagedRipgrep
}
