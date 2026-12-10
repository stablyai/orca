// Verify NSIS 7z payload uses only codecs nsis7z.dll can decode and drops no orcad-template files.
const { execFileSync } = require('node:child_process')
const { existsSync, lstatSync, readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { join, resolve } = require('node:path')
const {
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  orcadTemplatePackagedRipgrep
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const {
  ORCAD_TEMPLATE_RESOURCE_DIR,
  isOrcadTemplateRequired
} = require('../../orcad-distribution/template/packaged-orcad-template.cjs')

const ORCAD_TEMPLATE_MANIFEST_INSTALL_PATH = `resources/${ORCAD_TEMPLATE_RESOURCE_DIR}/${ORCAD_TEMPLATE_MANIFEST_FILENAME}`
const MAX_7Z_LIST_BUFFER = 64 * 1024 * 1024

// Codecs compiled into nsis-resources-3.4.1's nsis7z.dll (excludes 7-Zip 23+ ARM64 and RISCV filters).
const NSIS7Z_SUPPORTED_METHODS = new Set([
  'COPY',
  'LZMA',
  'LZMA2',
  'BCJ',
  'BCJ2',
  'DELTA',
  'SWAP2',
  'SWAP4',
  'PPC',
  'IA64',
  'ARM',
  'ARMT',
  'SPARC'
])

function normalizeArchivePath(archivePath) {
  return archivePath.replaceAll('\\', '/').replace(/^\.\//, '')
}

function parseKeyValueBlock(block) {
  const fields = {}
  for (const line of block.split(/\r?\n/)) {
    const match = /^([^=]+?)\s*=\s*(.*)$/.exec(line)
    if (!match) {
      continue
    }
    fields[match[1]] = match[2]
  }
  return fields
}

function isDirectoryEntry(fields) {
  return fields.Folder === '+' || /^D/i.test(fields.Attributes ?? '')
}

function parse7zTechnicalListing(output) {
  const normalized = output.replace(/\r\n/g, '\n')
  const separatorMatch = /\n-{10,}\n/.exec(normalized)
  if (!separatorMatch) {
    throw new Error('7za technical listing is missing the archive/entry separator')
  }
  const headerText = normalized.slice(0, separatorMatch.index)
  const entriesText = normalized.slice(separatorMatch.index + separatorMatch[0].length)
  const headerMarkerIndex = headerText.lastIndexOf('\n--\n')
  const header = parseKeyValueBlock(
    headerMarkerIndex === -1 ? headerText : headerText.slice(headerMarkerIndex + 4)
  )
  const files = []
  for (const rawBlock of entriesText.split(/\n{2,}/)) {
    const trimmed = rawBlock.trim()
    if (!trimmed) {
      continue
    }
    const fields = parseKeyValueBlock(trimmed)
    if (!fields.Path || isDirectoryEntry(fields)) {
      continue
    }
    files.push({
      path: normalizeArchivePath(fields.Path),
      method: fields.Method ?? '',
      size: fields.Size ? Number(fields.Size) : 0
    })
  }
  return { header, files }
}

function extractUnsupportedMethodTokens(methodString) {
  if (!methodString || !methodString.trim()) {
    return []
  }
  const unsupported = []
  for (const token of methodString.trim().split(/\s+/)) {
    const codec = token.split(':')[0].toUpperCase()
    if (!NSIS7Z_SUPPORTED_METHODS.has(codec)) {
      unsupported.push(codec)
    }
  }
  return [...new Set(unsupported)]
}

function findUnsupportedNsis7zMethods(listing) {
  const offenders = []
  const archiveUnsupported = extractUnsupportedMethodTokens(listing.header.Method)
  if (archiveUnsupported.length > 0) {
    offenders.push({
      path: '<archive-header>',
      method: listing.header.Method,
      unsupported: archiveUnsupported
    })
  }
  for (const file of listing.files) {
    const unsupported = extractUnsupportedMethodTokens(file.method)
    if (unsupported.length > 0) {
      offenders.push({
        path: file.path,
        method: file.method,
        unsupported
      })
    }
  }
  return offenders
}

function expectedOrcadTemplateInstallPaths(manifest) {
  const paths = new Set([ORCAD_TEMPLATE_MANIFEST_INSTALL_PATH])
  const packagedCommonPaths = manifest.packagedCommonPaths ?? {}
  for (const filename of Object.keys(manifest.commonSha256 ?? {})) {
    if (Object.hasOwn(packagedCommonPaths, filename)) {
      paths.add(`resources/${packagedCommonPaths[filename]}`)
    } else {
      paths.add(`resources/${ORCAD_TEMPLATE_RESOURCE_DIR}/${filename}`)
    }
  }
  for (const [target, targetManifest] of Object.entries(manifest.targets ?? {})) {
    const packagedRipgrep = orcadTemplatePackagedRipgrep(
      manifest.schemaVersion,
      target,
      targetManifest.packagedRipgrep
    )
    for (const filename of Object.keys(targetManifest.files ?? {})) {
      if (filename === packagedRipgrep) {
        paths.add(`resources/${filename}`)
      } else {
        paths.add(
          `resources/${ORCAD_TEMPLATE_RESOURCE_DIR}/${ORCAD_TEMPLATE_TARGETS_DIR}/${target}/${filename}`
        )
      }
    }
    if (targetManifest.browserName) {
      if (targetManifest.packagedBrowser === true) {
        paths.add(`resources/${targetManifest.browserName}`)
      } else {
        paths.add(
          `resources/${ORCAD_TEMPLATE_RESOURCE_DIR}/${ORCAD_TEMPLATE_TARGETS_DIR}/${target}/${targetManifest.browserName}`
        )
      }
    }
  }
  return [...paths].sort()
}

async function resolveDefault7zaPath() {
  const requireFromBuilder = createRequire(require.resolve('electron-builder/package.json'))
  const sevenZipToolset = requireFromBuilder('app-builder-lib/out/toolsets/7zip')
  return sevenZipToolset.getPath7za()
}

function isRegularFile(filePath) {
  try {
    const stats = lstatSync(filePath)
    return stats.isFile() && !stats.isSymbolicLink()
  } catch {
    return false
  }
}

async function verifyWindowsNsisInstallerPayload(installerPath, options = {}) {
  const { appOutDir, env = process.env, execFileSyncImpl = execFileSync } = options
  const sevenZaPath = options.sevenZaPath ?? (await resolveDefault7zaPath())
  const rawListing = execFileSyncImpl(sevenZaPath, ['l', '-slt', installerPath], {
    encoding: 'utf8',
    maxBuffer: MAX_7Z_LIST_BUFFER
  })
  const listing = parse7zTechnicalListing(rawListing)
  if (listing.header.Type !== '7z') {
    throw new Error(
      `[verify-windows-nsis-installer-payload] expected 7z payload in ${installerPath}, got ${String(listing.header.Type ?? '<missing>')}`
    )
  }
  if (listing.files.length === 0) {
    throw new Error(
      `[verify-windows-nsis-installer-payload] NSIS installer payload in ${installerPath} has no files`
    )
  }

  const unsupportedEntries = findUnsupportedNsis7zMethods(listing)
  if (unsupportedEntries.length > 0) {
    const preview = unsupportedEntries
      .slice(0, 20)
      .map(
        (entry) =>
          `  - ${entry.path} (Method: ${entry.method}; unsupported: ${entry.unsupported.join(', ')})`
      )
      .join('\n')
    const more =
      unsupportedEntries.length > 20 ? `\n  ... and ${unsupportedEntries.length - 20} more` : ''
    throw new Error(
      `[verify-windows-nsis-installer-payload] ${installerPath} contains ${unsupportedEntries.length} entry(s) using a 7z filter/codec nsis7z cannot decode:\n${preview}${more}`
    )
  }

  const payloadPaths = new Set(listing.files.map((file) => file.path))
  const unpackedManifestPath = appOutDir
    ? join(appOutDir, ...ORCAD_TEMPLATE_MANIFEST_INSTALL_PATH.split('/'))
    : null
  const hasUnpackedManifest = Boolean(unpackedManifestPath && existsSync(unpackedManifestPath))
  const hasPayloadManifest = payloadPaths.has(ORCAD_TEMPLATE_MANIFEST_INSTALL_PATH)

  if (!hasUnpackedManifest && !hasPayloadManifest) {
    if (isOrcadTemplateRequired(env)) {
      throw new Error(
        `[verify-windows-nsis-installer-payload] ORCA_REQUIRE_ORCAD_TEMPLATE=1 but ${ORCAD_TEMPLATE_MANIFEST_INSTALL_PATH} is missing from ${installerPath}`
      )
    }
    console.log(
      `[verify-windows-nsis-installer-payload] OK — verified ${listing.files.length} NSIS payload entries (no orcad-template in this build)`
    )
    return { checkedFiles: listing.files.length, checkedTemplateFiles: 0 }
  }

  const manifestJson = hasUnpackedManifest
    ? readFileSync(unpackedManifestPath, 'utf8')
    : execFileSyncImpl(
        sevenZaPath,
        ['e', '-so', '-bd', installerPath, ORCAD_TEMPLATE_MANIFEST_INSTALL_PATH],
        { encoding: 'utf8', maxBuffer: MAX_7Z_LIST_BUFFER }
      )
  const manifest = JSON.parse(manifestJson)
  const expectedTemplatePaths = expectedOrcadTemplateInstallPaths(manifest)

  if (appOutDir) {
    const missingUnpacked = expectedTemplatePaths.filter(
      (installPath) => !isRegularFile(join(appOutDir, ...installPath.split('/')))
    )
    if (missingUnpacked.length > 0) {
      throw new Error(
        `[verify-windows-nsis-installer-payload] unpacked install tree ${appOutDir} is missing ${missingUnpacked.length} file(s) listed in orcad-template.json:\n${missingUnpacked.map((p) => `  - ${p}`).join('\n')}`
      )
    }
  }

  const missingPayload = expectedTemplatePaths.filter(
    (installPath) => !payloadPaths.has(installPath)
  )
  if (missingPayload.length > 0) {
    throw new Error(
      `[verify-windows-nsis-installer-payload] NSIS installer payload ${installerPath} is missing ${missingPayload.length} file(s) listed in orcad-template.json:\n${missingPayload.map((p) => `  - ${p}`).join('\n')}`
    )
  }

  console.log(
    `[verify-windows-nsis-installer-payload] OK — verified ${listing.files.length} NSIS payload entries and ${expectedTemplatePaths.length} orcad-template files`
  )
  return {
    checkedFiles: listing.files.length,
    checkedTemplateFiles: expectedTemplatePaths.length
  }
}

module.exports = {
  NSIS7Z_SUPPORTED_METHODS,
  ORCAD_TEMPLATE_MANIFEST_INSTALL_PATH,
  expectedOrcadTemplateInstallPaths,
  findUnsupportedNsis7zMethods,
  parse7zTechnicalListing,
  verifyWindowsNsisInstallerPayload
}

if (require.main === module) {
  const args = process.argv.slice(2)
  let installerPath
  let appOutDir
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--app-out-dir') {
      appOutDir = args[++i]
    } else if (!installerPath) {
      installerPath = args[i]
    } else {
      console.error(
        'usage: verify-windows-nsis-installer-payload.cjs <installer.exe> [--app-out-dir <dir>]'
      )
      process.exit(2)
    }
  }
  if (!installerPath) {
    console.error(
      'usage: verify-windows-nsis-installer-payload.cjs <installer.exe> [--app-out-dir <dir>]'
    )
    process.exit(2)
  }
  verifyWindowsNsisInstallerPayload(resolve(installerPath), {
    appOutDir: appOutDir ? resolve(appOutDir) : undefined
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
