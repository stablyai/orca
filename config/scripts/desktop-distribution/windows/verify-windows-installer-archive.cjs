const { execFileSync } = require('node:child_process')
const { basename } = require('node:path')
const {
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  orcadTemplatePackagedRipgrep
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const {
  isOrcadTemplateRequired
} = require('../../orcad-distribution/template/packaged-orcad-template.cjs')

const ORCAD_TEMPLATE_MANIFEST_ARCHIVE_PATH = `resources/orcad-template/${ORCAD_TEMPLATE_MANIFEST_FILENAME}`

// Codecs compiled into nsis-resources 3.4.1's nsis7z.dll (older LZMA SDK; lacks 7-Zip 23+ ARM64/RISCV).
const NSIS_DECODABLE_7Z_CODECS = new Set([
  'COPY',
  'LZMA',
  'LZMA2',
  'BCJ',
  'BCJ2',
  'DELTA',
  'PPC',
  'IA64',
  'ARM',
  'ARMT',
  'SPARC'
])

function normalizeArchivePath(entryPath) {
  return entryPath.replaceAll('\\', '/')
}

/** Parses `7za l -slt` output into normalized archive member entries. */
function parseSevenZipTechnicalListing(stdout) {
  const dividerMatch = stdout.match(/^-{5,}\r?\n/m)
  const body = dividerMatch ? stdout.slice(dividerMatch.index + dividerMatch[0].length) : stdout
  const entries = []
  for (const block of body.split(/\r?\n\r?\n/)) {
    const fields = {}
    for (const line of block.split(/\r?\n/)) {
      const match = line.match(/^([^=]+?) = (.*)$/)
      if (match) {
        fields[match[1].trim()] = match[2].trim()
      }
    }
    if (!fields.Path || fields.Type) {
      continue
    }
    const isDirectory = fields.Folder === '+' || (fields.Attributes ?? '').includes('D')
    entries.push({
      rawPath: fields.Path,
      path: normalizeArchivePath(fields.Path),
      size: Number(fields.Size || 0),
      method: fields.Method ?? '',
      isDirectory
    })
  }
  return entries
}

/** Returns file entries whose 7z method chain includes a codec NSIS nsis7z.dll cannot decode. */
function findUnsupportedNsis7zEntries(entries) {
  const unsupported = []
  for (const entry of entries) {
    if (entry.isDirectory) {
      continue
    }
    if (entry.size === 0 && entry.method === '') {
      continue
    }
    const codecs = entry.method
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => token.split(':')[0].toUpperCase())
    if (codecs.length === 0) {
      unsupported.push({ path: entry.path, method: '(missing)', unsupportedCodecs: ['(missing)'] })
      continue
    }
    const badCodecs = codecs.filter((codec) => !NSIS_DECODABLE_7Z_CODECS.has(codec))
    if (badCodecs.length > 0) {
      unsupported.push({ path: entry.path, method: entry.method, unsupportedCodecs: badCodecs })
    }
  }
  return unsupported
}

/** Computes every installer-relative `resources/...` path referenced by `orcad-template.json`. */
function expectedOrcadTemplatePayloadPaths(manifest) {
  const expected = new Set([ORCAD_TEMPLATE_MANIFEST_ARCHIVE_PATH])
  const packagedCommonPaths =
    manifest.packagedCommonPaths && typeof manifest.packagedCommonPaths === 'object'
      ? manifest.packagedCommonPaths
      : {}
  for (const filename of Object.keys(manifest.commonSha256 ?? {})) {
    const sharedRel = Object.hasOwn(packagedCommonPaths, filename)
      ? packagedCommonPaths[filename]
      : undefined
    expected.add(
      sharedRel !== undefined ? `resources/${sharedRel}` : `resources/orcad-template/${filename}`
    )
  }
  for (const [target, targetManifest] of Object.entries(manifest.targets ?? {})) {
    const packagedRipgrep = orcadTemplatePackagedRipgrep(
      manifest.schemaVersion,
      target,
      targetManifest.packagedRipgrep
    )
    for (const filename of Object.keys(targetManifest.files ?? {})) {
      expected.add(
        filename === packagedRipgrep
          ? `resources/${filename}`
          : `resources/orcad-template/${ORCAD_TEMPLATE_TARGETS_DIR}/${target}/${filename}`
      )
    }
    if (typeof targetManifest.browserName === 'string' && targetManifest.browserName.length > 0) {
      expected.add(
        targetManifest.packagedBrowser === true
          ? `resources/${targetManifest.browserName}`
          : `resources/orcad-template/${ORCAD_TEMPLATE_TARGETS_DIR}/${target}/${targetManifest.browserName}`
      )
    }
  }
  return [...expected].sort()
}

async function resolveSevenZipBinary(sevenZaPath) {
  if (sevenZaPath) {
    return sevenZaPath
  }
  const { resolve7zaPath } = await import('../../archives/seven-zip/resolve-7za-path.mjs')
  return resolve7zaPath()
}

async function verifyWindowsInstallerArchive(installerPath, options = {}) {
  const { env = process.env, sevenZaPath } = options
  const sevenZa = await resolveSevenZipBinary(sevenZaPath)
  const listingOutput = execFileSync(sevenZa, ['l', '-slt', installerPath], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  const entries = parseSevenZipTechnicalListing(listingOutput)
  const fileEntries = entries.filter((entry) => !entry.isDirectory)
  if (fileEntries.length === 0) {
    throw new Error(
      `[verify-windows-installer-archive] ${basename(installerPath)} contains no 7z payload files`
    )
  }

  const unsupported = findUnsupportedNsis7zEntries(fileEntries)
  if (unsupported.length > 0) {
    const sample = unsupported
      .slice(0, 10)
      .map((item) => `  ${item.path} [${item.method}]`)
      .join('\n')
    const suffix = unsupported.length > 10 ? `\n  ... and ${unsupported.length - 10} more` : ''
    throw new Error(
      `[verify-windows-installer-archive] ${basename(installerPath)} has ${unsupported.length} payload entry(ies) using codecs NSIS nsis7z cannot decode:\n${sample}${suffix}`
    )
  }

  const fileByPath = new Map(fileEntries.map((entry) => [entry.path, entry]))
  const manifestEntry = fileByPath.get(ORCAD_TEMPLATE_MANIFEST_ARCHIVE_PATH)
  let checkedTemplatePaths = 0
  if (!manifestEntry) {
    if (isOrcadTemplateRequired(env)) {
      throw new Error(
        `[verify-windows-installer-archive] ${basename(installerPath)} is missing ${ORCAD_TEMPLATE_MANIFEST_ARCHIVE_PATH}`
      )
    }
  } else {
    const manifestJson = execFileSync(sevenZa, ['e', '-so', installerPath, manifestEntry.rawPath], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    })
    const manifest = JSON.parse(manifestJson)
    const expectedPaths = expectedOrcadTemplatePayloadPaths(manifest)
    const missing = expectedPaths.filter((archivePath) => !fileByPath.has(archivePath))
    if (missing.length > 0) {
      const sample = missing
        .slice(0, 10)
        .map((item) => `  ${item}`)
        .join('\n')
      const suffix = missing.length > 10 ? `\n  ... and ${missing.length - 10} more` : ''
      throw new Error(
        `[verify-windows-installer-archive] ${basename(installerPath)} is missing ${missing.length} file(s) listed in ${ORCAD_TEMPLATE_MANIFEST_FILENAME}:\n${sample}${suffix}`
      )
    }
    checkedTemplatePaths = expectedPaths.length
  }

  const templateNote =
    checkedTemplatePaths > 0 ? ` and ${checkedTemplatePaths} orcad-template path(s)` : ''
  console.log(
    `[verify-windows-installer-archive] OK — verified ${fileEntries.length} NSIS payload file(s)${templateNote}`
  )
  return { fileCount: fileEntries.length, checkedTemplatePaths }
}

module.exports = {
  NSIS_DECODABLE_7Z_CODECS,
  expectedOrcadTemplatePayloadPaths,
  findUnsupportedNsis7zEntries,
  parseSevenZipTechnicalListing,
  verifyWindowsInstallerArchive
}
