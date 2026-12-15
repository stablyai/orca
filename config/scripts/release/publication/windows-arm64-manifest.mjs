<<<<<<< HEAD
// Pure parsing and integrity checks for Windows ARM64 release triples
// (topo-windows-setup-arm64.exe, topo-windows-setup-arm64.exe.blockmap, latest-arm64.yml).
=======
// Pure parsing and integrity checks for Windows ARM64 release sets
// (orca-windows-setup-arm64.exe, orca-windows-setup-arm64.exe.blockmap, latest-arm64.yml, stable-arm64.yml).
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
// Uses only Node built-ins so workflow jobs without pnpm install can import it directly.

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

<<<<<<< HEAD
export const WINDOWS_ARM64_INSTALLER_ASSET = 'topo-windows-setup-arm64.exe'
export const WINDOWS_ARM64_BLOCKMAP_ASSET = 'topo-windows-setup-arm64.exe.blockmap'
=======
export const WINDOWS_X64_INSTALLER_ASSET = 'orca-windows-setup.exe'
export const WINDOWS_X64_BLOCKMAP_ASSET = 'orca-windows-setup.exe.blockmap'
export const WINDOWS_X64_MANIFEST_ASSET = 'latest.yml'
export const WINDOWS_X64_BRIDGE_MANIFEST_ASSET = 'stable.yml'

export const WINDOWS_ARM64_INSTALLER_ASSET = 'orca-windows-setup-arm64.exe'
export const WINDOWS_ARM64_BLOCKMAP_ASSET = 'orca-windows-setup-arm64.exe.blockmap'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
export const WINDOWS_ARM64_MANIFEST_ASSET = 'latest-arm64.yml'
export const WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET = 'stable-arm64.yml'
export const WINDOWS_ARM64_ASSET_NAMES = [
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_BLOCKMAP_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET
]

const DESKTOP_VERSION_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.(0|[1-9]\d*)(?:\.([0-9A-Za-z]+))?)?$/
const BASE64_SHA512_PATTERN = /^[A-Za-z0-9+/]{86}==$/

export function parseDesktopVersion(tagOrVersion) {
  if (typeof tagOrVersion !== 'string') {
    return null
  }
  const trimmed = tagOrVersion.trim()
  const match = DESKTOP_VERSION_PATTERN.exec(trimmed)
  if (!match) {
    return null
  }
  const version = trimmed.replace(/^v/i, '')
  return {
    raw: trimmed,
    version,
    tag: `v${version}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    rc: match[4] === undefined ? null : Number(match[4]),
    suffix: match[5] ?? null
  }
}

function compareSuffixIdentifiers(a, b) {
  if (a === b) {
    return 0
  }
  if (a === null) {
    return -1
  }
  if (b === null) {
    return 1
  }
  const aNum = /^\d+$/.test(a)
  const bNum = /^\d+$/.test(b)
  if (aNum && bNum) {
    const diff = BigInt(a) - BigInt(b)
    return diff < 0n ? -1 : diff > 0n ? 1 : 0
  }
  if (aNum !== bNum) {
    return aNum ? -1 : 1
  }
  return a < b ? -1 : 1
}

export function compareDesktopVersions(left, right) {
  const a = typeof left === 'string' ? parseDesktopVersion(left) : left
  const b = typeof right === 'string' ? parseDesktopVersion(right) : right
  if (!a || !b) {
    throw new Error(`Cannot compare non-desktop versions: ${String(left)} vs ${String(right)}`)
  }
  const baseDiff = a.major - b.major || a.minor - b.minor || a.patch - b.patch
  if (baseDiff !== 0) {
    return baseDiff
  }
  if (a.rc === b.rc) {
    return compareSuffixIdentifiers(a.suffix, b.suffix)
  }
  if (a.rc === null) {
    return 1
  }
  if (b.rc === null) {
    return -1
  }
  return a.rc - b.rc
}

function unquoteYamlScalar(rawValue) {
  const trimmed = rawValue.trim()
  const quoted =
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')))
  return quoted ? trimmed.slice(1, -1) : trimmed
}

function parsePositiveInteger(rawValue) {
  const trimmed = unquoteYamlScalar(rawValue)
  if (!/^\d+$/.test(trimmed)) {
    return null
  }
  const value = Number(trimmed)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function applyFileEntryField(entry, key, rawValue) {
  if (key === 'url' || key === 'sha512') {
    entry[key] = unquoteYamlScalar(rawValue)
  } else if (key === 'size' || key === 'blockMapSize') {
    entry[key] = parsePositiveInteger(rawValue)
  }
}

export function parseWindowsUpdateManifest(manifestText) {
  if (typeof manifestText !== 'string' || manifestText.trim().length === 0) {
    throw new Error('Windows update manifest is empty')
  }
  /** @type {{ version: string | null, path: string | null, sha512: string | null, releaseDate: string | null, files: Array<{ url?: string, sha512?: string, size?: number | null, blockMapSize?: number | null }> }} */
  const result = { version: null, path: null, sha512: null, releaseDate: null, files: [] }
  let inFilesSection = false
  let currentFile = null

  for (const rawLine of manifestText.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (rawLine.length === rawLine.trimStart().length) {
      inFilesSection = false
      currentFile = null
      const topMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(rawLine)
      if (!topMatch) {
        continue
      }
      const [, key, rest] = topMatch
      if (key === 'files' && rest.trim() === '') {
        inFilesSection = true
      } else if (key === 'version') {
        result.version = unquoteYamlScalar(rest)
      } else if (key === 'path') {
        result.path = unquoteYamlScalar(rest)
      } else if (key === 'sha512') {
        result.sha512 = unquoteYamlScalar(rest)
      } else if (key === 'releaseDate') {
        result.releaseDate = unquoteYamlScalar(rest)
      }
      continue
    }
    if (!inFilesSection) {
      continue
    }
    const itemMatch = /^\s+-\s*([A-Za-z0-9_-]+):\s*(.*)$/.exec(rawLine)
    if (itemMatch) {
      currentFile = {}
      result.files.push(currentFile)
      applyFileEntryField(currentFile, itemMatch[1], itemMatch[2])
      continue
    }
    const fieldMatch = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(rawLine)
    if (fieldMatch && currentFile) {
      applyFileEntryField(currentFile, fieldMatch[1], fieldMatch[2])
    }
  }

  return result
}

export function isValidBase64Sha512(value) {
  return (
    typeof value === 'string' &&
    BASE64_SHA512_PATTERN.test(value) &&
    Buffer.from(value, 'base64').length === 64
  )
}

export function validateWindowsArm64ManifestForRelease({
  manifestText,
  targetTag,
  requireFresh = false,
  exeSize,
  blockmapSize
}) {
  const target = parseDesktopVersion(targetTag)
  if (!target) {
    throw new Error(`Invalid desktop release tag: ${targetTag}`)
  }

  const parsed = parseWindowsUpdateManifest(manifestText)
  const manifestVersion = parseDesktopVersion(parsed.version)
  if (!manifestVersion) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} has missing or invalid desktop version: ${String(parsed.version)}`
    )
  }

  const versionDiff = compareDesktopVersions(manifestVersion, target)
  if (versionDiff > 0) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} version ${manifestVersion.version} is newer than release ${targetTag}`
    )
  }
  if (requireFresh && versionDiff !== 0) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} version ${manifestVersion.version} does not match ${targetTag} (release_windows_arm64=true requires a fresh build)`
    )
  }
  if (target.rc === null && manifestVersion.rc !== null) {
    throw new Error(
      `Stable release ${targetTag} cannot ship prerelease Windows ARM64 version ${manifestVersion.version}`
    )
  }
  if (
    (target.suffix === null && manifestVersion.suffix !== null) ||
    (target.suffix !== null &&
      manifestVersion.suffix !== null &&
      manifestVersion.suffix !== target.suffix)
  ) {
    throw new Error(
      `Release ${targetTag} cannot carry forward mismatched suffixed Windows ARM64 version ${manifestVersion.version}`
    )
  }

  if (parsed.path !== WINDOWS_ARM64_INSTALLER_ASSET) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} path must be ${WINDOWS_ARM64_INSTALLER_ASSET}, got ${String(parsed.path)}`
    )
  }
  if (!isValidBase64Sha512(parsed.sha512)) {
    throw new Error(`${WINDOWS_ARM64_MANIFEST_ASSET} has an invalid top-level sha512`)
  }
  const fileEntry = parsed.files.find((item) => item.url === WINDOWS_ARM64_INSTALLER_ASSET)
  if (!fileEntry) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} is missing files entry for ${WINDOWS_ARM64_INSTALLER_ASSET}`
    )
  }
  if (fileEntry.sha512 !== parsed.sha512) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} files[0].sha512 does not match top-level sha512`
    )
  }
  if (!Number.isSafeInteger(fileEntry.size) || fileEntry.size <= 0) {
    throw new Error(`${WINDOWS_ARM64_MANIFEST_ASSET} has an invalid installer size`)
  }
  if (exeSize !== undefined && fileEntry.size !== exeSize) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} size (${String(fileEntry.size)}) does not match ${WINDOWS_ARM64_INSTALLER_ASSET} (${String(exeSize)})`
    )
  }
  if (
    fileEntry.blockMapSize !== undefined &&
    blockmapSize !== undefined &&
    fileEntry.blockMapSize !== blockmapSize
  ) {
    throw new Error(
      `${WINDOWS_ARM64_MANIFEST_ASSET} blockMapSize (${String(fileEntry.blockMapSize)}) does not match ${WINDOWS_ARM64_BLOCKMAP_ASSET} (${String(blockmapSize)})`
    )
  }

  return {
    version: manifestVersion.version,
    sha512: parsed.sha512,
    size: fileEntry.size,
    blockMapSize: fileEntry.blockMapSize ?? null,
    carriedForward: versionDiff < 0
  }
}

export function validateBlockmapBuffer(blockmapBuffer, expectedInstallerSize) {
  let decoded
  try {
    decoded = JSON.parse(gunzipSync(blockmapBuffer).toString('utf8'))
  } catch (error) {
    throw new Error(
      `${WINDOWS_ARM64_BLOCKMAP_ASSET} is not a valid gzip-compressed JSON blockmap: ${error.message}`
    )
  }
  if (String(decoded?.version) !== '2') {
    throw new Error(
      `${WINDOWS_ARM64_BLOCKMAP_ASSET} has unsupported blockmap version: ${String(decoded?.version)}`
    )
  }
  const primary = Array.isArray(decoded.files) ? decoded.files[0] : null
  const offset = primary?.offset ?? 0
  const sizes = Array.isArray(primary?.sizes) ? primary.sizes : null
  const checksums = Array.isArray(primary?.checksums) ? primary.checksums : null
  if (!primary || offset !== 0) {
    throw new Error(`${WINDOWS_ARM64_BLOCKMAP_ASSET} must have a primary file entry at offset 0`)
  }
  if (!sizes || !checksums || sizes.length === 0 || sizes.length !== checksums.length) {
    throw new Error(`${WINDOWS_ARM64_BLOCKMAP_ASSET} has mismatched or empty chunk sizes/checksums`)
  }
  let totalChunkBytes = 0
  for (let i = 0; i < sizes.length; i += 1) {
    if (!Number.isSafeInteger(sizes[i]) || sizes[i] <= 0) {
      throw new Error(`${WINDOWS_ARM64_BLOCKMAP_ASSET} has an invalid chunk size at index ${i}`)
    }
    if (typeof checksums[i] !== 'string' || checksums[i].length === 0) {
      throw new Error(`${WINDOWS_ARM64_BLOCKMAP_ASSET} has an empty chunk checksum at index ${i}`)
    }
    totalChunkBytes += sizes[i]
  }
  if (expectedInstallerSize !== undefined && totalChunkBytes !== expectedInstallerSize) {
    throw new Error(
      `${WINDOWS_ARM64_BLOCKMAP_ASSET} covers ${String(totalChunkBytes)} bytes, expected ${String(expectedInstallerSize)} for ${WINDOWS_ARM64_INSTALLER_ASSET}`
    )
  }
  return { chunkCount: sizes.length, coveredBytes: totalChunkBytes }
}

export async function hashFile(filePath, algorithm, encoding) {
  const hash = createHash(algorithm)
  let bytes = 0
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk)
    bytes += chunk.length
  }
  return { digest: hash.digest(encoding), bytes }
}

export async function verifyLocalWindowsArm64Triple({
  dir,
  targetTag,
  requireFresh = false,
  requireBridgeManifest = true
}) {
  const manifestPath = join(dir, WINDOWS_ARM64_MANIFEST_ASSET)
  const bridgeManifestPath = join(dir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET)
  const exePath = join(dir, WINDOWS_ARM64_INSTALLER_ASSET)
  const blockmapPath = join(dir, WINDOWS_ARM64_BLOCKMAP_ASSET)
  const requiredFiles = [
    [WINDOWS_ARM64_MANIFEST_ASSET, manifestPath],
    ...(requireBridgeManifest ? [[WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET, bridgeManifestPath]] : []),
    [WINDOWS_ARM64_INSTALLER_ASSET, exePath],
    [WINDOWS_ARM64_BLOCKMAP_ASSET, blockmapPath]
  ]
  for (const [label, filePath] of requiredFiles) {
    if (!existsSync(filePath)) {
      throw new Error(`Missing Windows ARM64 file ${label} at ${filePath}`)
    }
  }

  const manifestBytes = readFileSync(manifestPath)
  if (existsSync(bridgeManifestPath)) {
    const bridgeManifestBytes = readFileSync(bridgeManifestPath)
    if (!manifestBytes.equals(bridgeManifestBytes)) {
      throw new Error(
        `${WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET} is not byte-identical to ${WINDOWS_ARM64_MANIFEST_ASSET}`
      )
    }
  }

  const manifest = validateWindowsArm64ManifestForRelease({
    manifestText: manifestBytes.toString('utf8'),
    targetTag,
    requireFresh,
    exeSize: statSync(exePath).size,
    blockmapSize: statSync(blockmapPath).size
  })
  const { digest: sha512, bytes } = await hashFile(exePath, 'sha512', 'base64')
  if (bytes !== manifest.size) {
    throw new Error(
      `${WINDOWS_ARM64_INSTALLER_ASSET} size (${bytes}) does not match ${WINDOWS_ARM64_MANIFEST_ASSET} (${manifest.size})`
    )
  }
  if (sha512 !== manifest.sha512) {
    throw new Error(
      `${WINDOWS_ARM64_INSTALLER_ASSET} sha512 (${sha512}) does not match ${WINDOWS_ARM64_MANIFEST_ASSET} (${manifest.sha512})`
    )
  }
  const blockmap = validateBlockmapBuffer(readFileSync(blockmapPath), bytes)
  return { ...manifest, chunkCount: blockmap.chunkCount }
}

export function formatWindowsArm64CarryForwardReleaseNote(version) {
  return `> Windows ARM64 stays on version ${version} in this release.`
}
