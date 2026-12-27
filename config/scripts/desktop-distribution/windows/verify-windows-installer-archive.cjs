const { execFileSync } = require('node:child_process')
const { basename, resolve } = require('node:path')
const {
  ORCAD_TEMPLATE_MANIFEST_FILENAME
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const {
  isOrcadTemplateRequired
} = require('../../orcad-distribution/template/packaged-orcad-template.cjs')
const {
  listOrcadTemplateResourcePaths
} = require('../../orcad-distribution/template/verify-packaged-orcad-template.cjs')

const ORCAD_TEMPLATE_MANIFEST_ARCHIVE_PATH = `resources/orcad-template/${ORCAD_TEMPLATE_MANIFEST_FILENAME}`
const BUNDLED_BUN_AOT_ARCHIVE_PATH = 'resources/runtime/bun-aot/orca-runtime.exe'

// Codecs compiled into nsis-resources 3.4.1's nsis7z.dll (excludes 7-Zip 23+ ARM64/RISCV).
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

// Why -t7z: on macOS/Linux, 7za is full 7zz and otherwise opens the outer NSIS container instead of the embedded 7z payload.
function buildSevenZipListArgs(installerPath) {
  return ['l', '-t7z', '-sccUTF-8', '-slt', installerPath]
}

function buildSevenZipExtractArgs(installerPath, entryRawPath) {
  return ['e', '-t7z', '-sccUTF-8', '-so', installerPath, entryRawPath]
}

/** Parses `7za l -t7z -slt` output into normalized archive member entries. */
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
  return listOrcadTemplateResourcePaths(manifest).map((relPath) => `resources/${relPath}`)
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
  const listingOutput = execFileSync(sevenZa, buildSevenZipListArgs(installerPath), {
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
  // Check env inline so restoring this script onto older release tags has no extra config/ dependency.
  if (
    env.ORCA_REQUIRE_BUNDLED_BUN_AOT_RUNTIME === '1' &&
    !fileByPath.has(BUNDLED_BUN_AOT_ARCHIVE_PATH)
  ) {
    throw new Error(
      `[verify-windows-installer-archive] ${basename(installerPath)} is missing ${BUNDLED_BUN_AOT_ARCHIVE_PATH}`
    )
  }
  const manifestEntry = fileByPath.get(ORCAD_TEMPLATE_MANIFEST_ARCHIVE_PATH)
  let checkedTemplatePaths = 0
  if (!manifestEntry) {
    if (isOrcadTemplateRequired(env)) {
      throw new Error(
        `[verify-windows-installer-archive] ${basename(installerPath)} is missing ${ORCAD_TEMPLATE_MANIFEST_ARCHIVE_PATH}`
      )
    }
  } else {
    const manifestJson = execFileSync(
      sevenZa,
      buildSevenZipExtractArgs(installerPath, manifestEntry.rawPath),
      {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024
      }
    )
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
  buildSevenZipExtractArgs,
  buildSevenZipListArgs,
  expectedOrcadTemplatePayloadPaths,
  findUnsupportedNsis7zEntries,
  parseSevenZipTechnicalListing,
  verifyWindowsInstallerArchive
}

if (require.main === module) {
  const [installerPath] = process.argv.slice(2)
  if (!installerPath) {
    console.error('usage: verify-windows-installer-archive.cjs <installer.exe>')
    process.exit(2)
  }
  verifyWindowsInstallerArchive(resolve(installerPath)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
