#!/usr/bin/env node

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'

const UNINSTALLER_REL_PATH = 'uninstaller/orca-uninstaller.exe'
const PE32_MAGIC = 0x10b
const PE32PLUS_MAGIC = 0x20b
const SUPPORTED_ARCHES = new Set(['x64', 'arm64'])

export function parseArchesArg(value, fallback = ['x64', 'arm64']) {
  if (value === undefined || value === null) {
    return [...fallback]
  }
  const arches = [
    ...new Set(
      String(value)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  ]
  if (arches.length === 0) {
    throw new Error('At least one Windows architecture must be specified')
  }
  for (const arch of arches) {
    if (!SUPPORTED_ARCHES.has(arch)) {
      throw new Error(`Unsupported Windows architecture: ${arch}`)
    }
  }
  return arches
}

function toPosixPath(path) {
  return path.replaceAll('\\', '/')
}

function assertSafeRelativePosixPath(relPath) {
  if (!relPath || relPath.startsWith('/') || relPath.includes(':')) {
    throw new Error(`Unsafe signing list path: ${relPath}`)
  }
  for (const segment of relPath.split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error(`Unsafe signing list path: ${relPath}`)
    }
  }
}

function fromPosixPath(baseDir, posixRelPath) {
  return join(baseDir, ...posixRelPath.split('/'))
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function readSigningList(listPath) {
  return readFileSync(listPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function parsePeSecurityLayout(buf) {
  if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
    return null
  }
  const peOffset = buf.readUInt32LE(0x3c)
  if (peOffset + 24 > buf.length) {
    return null
  }
  if (
    buf[peOffset] !== 0x50 ||
    buf[peOffset + 1] !== 0x45 ||
    buf[peOffset + 2] !== 0x00 ||
    buf[peOffset + 3] !== 0x00
  ) {
    return null
  }
  const optOffset = peOffset + 24
  if (optOffset + 2 > buf.length) {
    return null
  }
  const magic = buf.readUInt16LE(optOffset)
  const isPe32Plus = magic === PE32PLUS_MAGIC
  if (magic !== PE32_MAGIC && !isPe32Plus) {
    return null
  }
  const rvaCountOffset = optOffset + (isPe32Plus ? 108 : 92)
  const certDirOffset = optOffset + (isPe32Plus ? 144 : 128)
  const checksumOffset = optOffset + 64
  if (certDirOffset + 8 > buf.length || rvaCountOffset + 4 > buf.length) {
    return null
  }
  const numberOfRvaAndSizes = buf.readUInt32LE(rvaCountOffset)
  if (numberOfRvaAndSizes <= 4) {
    return null
  }
  const certOffset = buf.readUInt32LE(certDirOffset)
  const certSize = buf.readUInt32LE(certDirOffset + 4)
  return { peOffset, magic, checksumOffset, certDirOffset, certOffset, certSize }
}

function zeroPeSignatureFields(buf, layout) {
  const copy = Buffer.from(buf)
  copy.fill(0, layout.checksumOffset, layout.checksumOffset + 4)
  copy.fill(0, layout.certDirOffset, layout.certDirOffset + 8)
  return copy
}

/**
 * Proves that `signedBuf` is byte-for-byte identical to `unsignedBuf` except for the PE CheckSum,
 * Certificate Table directory entry, optional 0-7 zero-byte alignment padding, and appended WIN_CERTIFICATE table.
 */
export function peMatchesUnsignedSource(unsignedBuf, signedBuf) {
  const uLayout = parsePeSecurityLayout(unsignedBuf)
  const sLayout = parsePeSecurityLayout(signedBuf)
  if (!uLayout || !sLayout) {
    return false
  }
  if (uLayout.peOffset !== sLayout.peOffset || uLayout.magic !== sLayout.magic) {
    return false
  }
  if (uLayout.certOffset !== 0 || uLayout.certSize !== 0) {
    return false
  }
  if (
    sLayout.certOffset < unsignedBuf.length ||
    sLayout.certOffset > unsignedBuf.length + 7 ||
    sLayout.certSize === 0 ||
    sLayout.certOffset + sLayout.certSize !== signedBuf.length
  ) {
    return false
  }
  for (let i = unsignedBuf.length; i < sLayout.certOffset; i += 1) {
    if (signedBuf[i] !== 0) {
      return false
    }
  }
  const normalizedUnsigned = zeroPeSignatureFields(unsignedBuf, uLayout)
  const normalizedSigned = zeroPeSignatureFields(signedBuf.subarray(0, unsignedBuf.length), sLayout)
  return Buffer.compare(normalizedUnsigned, normalizedSigned) === 0
}

/**
 * Computes the unique `<sha256><ext>` signed-PE cache keys required by the staged unsigned PEs.
 */
export function collectInnerSigningCacheKeys({ inputDir, arches = ['x64', 'arm64'] }) {
  const keys = new Set()
  for (const arch of arches) {
    const listPath = join(inputDir, arch, 'inner-signing-list.txt')
    const stageDir = join(inputDir, arch, 'signing-stage')
    if (!existsSync(listPath)) {
      throw new Error(`Missing staged inner signing list for ${arch} at ${listPath}`)
    }
    if (!existsSync(stageDir)) {
      throw new Error(`Missing staged inner binaries directory for ${arch} at ${stageDir}`)
    }
    const listedRelPaths = readSigningList(listPath).map(toPosixPath)
    if (!listedRelPaths.includes('Orca.exe')) {
      throw new Error(`Missing Orca.exe in ${arch} inner signing list`)
    }
    for (const relPath of [...listedRelPaths, UNINSTALLER_REL_PATH]) {
      assertSafeRelativePosixPath(relPath)
      const sourcePath = fromPosixPath(stageDir, relPath)
      if (!existsSync(sourcePath)) {
        throw new Error(`Missing staged PE file for ${arch}: ${sourcePath}`)
      }
      const digest = sha256Buffer(readFileSync(sourcePath))
      const ext = extname(relPath).toLowerCase()
      keys.add(`${digest}${ext}`)
    }
  }
  return [...keys].sort()
}

/**
 * Combines per-architecture unsigned Windows inner PE stages into one SignPath batch,
 * reusing verified SignPath-signed cached binaries for unchanged PEs and staging remaining
 * byte-identical binaries once by SHA-256.
 */
export function combineInnerSigningBatch({
  inputDir,
  outputDir,
  manifestPath,
  listOutputDir,
  cacheDir,
  arches = ['x64', 'arm64']
}) {
  mkdirSync(outputDir, { recursive: true })
  const seenByHash = new Map()
  const entries = {}
  let uniqueFiles = 0
  let dedupedFiles = 0
  let dedupedBytes = 0
  let cachedFiles = 0
  let cachedBytes = 0
  let stagedNodeFiles = 0
  let stagedExeFiles = 0
  let smallestCachedNode = null
  let smallestCachedExe = null

  for (const arch of arches) {
    const listPath = join(inputDir, arch, 'inner-signing-list.txt')
    const stageDir = join(inputDir, arch, 'signing-stage')
    if (!existsSync(listPath)) {
      throw new Error(`Missing staged inner signing list for ${arch} at ${listPath}`)
    }
    if (!existsSync(stageDir)) {
      throw new Error(`Missing staged inner binaries directory for ${arch} at ${stageDir}`)
    }
    if (listOutputDir) {
      mkdirSync(listOutputDir, { recursive: true })
      copyFileSync(listPath, join(listOutputDir, `inner-signing-list-${arch}.txt`))
    }

    const listedRelPaths = readSigningList(listPath).map(toPosixPath)
    if (!listedRelPaths.includes('Orca.exe')) {
      throw new Error(`Missing Orca.exe in ${arch} inner signing list`)
    }
    const allRelPaths = [...listedRelPaths, UNINSTALLER_REL_PATH]
    const archEntries = {}

    for (const relPath of allRelPaths) {
      assertSafeRelativePosixPath(relPath)
      const sourcePath = fromPosixPath(stageDir, relPath)
      if (!existsSync(sourcePath)) {
        throw new Error(`Missing staged PE file for ${arch}: ${sourcePath}`)
      }
      const stagedPath = `${arch}/${relPath}`
      const sourceBuf = readFileSync(sourcePath)
      const digest = sha256Buffer(sourceBuf)
      const ext = extname(relPath).toLowerCase()
      const cacheFile = `${digest}${ext}`

      if (cacheDir) {
        const cachedPath = join(cacheDir, cacheFile)
        if (existsSync(cachedPath)) {
          const cachedBuf = readFileSync(cachedPath)
          if (peMatchesUnsignedSource(sourceBuf, cachedBuf)) {
            archEntries[relPath] = { source: 'cache', cacheFile }
            cachedFiles += 1
            cachedBytes += sourceBuf.length
            if (
              ext === '.node' &&
              (smallestCachedNode === null || sourceBuf.length < smallestCachedNode.size)
            ) {
              smallestCachedNode = { arch, relPath, sourcePath, cacheFile, size: sourceBuf.length }
            }
            if (
              ext === '.exe' &&
              (smallestCachedExe === null || sourceBuf.length < smallestCachedExe.size)
            ) {
              smallestCachedExe = { arch, relPath, sourcePath, cacheFile, size: sourceBuf.length }
            }
            continue
          }
          // Cached binary does not match this unsigned PE; drop it and re-sign cleanly.
          rmSync(cachedPath, { force: true })
        }
      }

      const existingStaged = seenByHash.get(digest)
      if (existingStaged) {
        archEntries[relPath] = { source: 'signed', stagedPath: existingStaged, cacheFile }
        dedupedFiles += 1
        dedupedBytes += sourceBuf.length
        continue
      }
      const destPath = fromPosixPath(outputDir, stagedPath)
      mkdirSync(dirname(destPath), { recursive: true })
      copyFileSync(sourcePath, destPath)
      seenByHash.set(digest, stagedPath)
      archEntries[relPath] = { source: 'signed', stagedPath, cacheFile }
      uniqueFiles += 1
      if (ext === '.node') {
        stagedNodeFiles += 1
      } else if (ext === '.exe') {
        stagedExeFiles += 1
      }
    }

    entries[arch] = archEntries
  }

  // SignPath windows-inner-binaries-zip artifact config; satisfied only when an inner request will actually run:
  //   <include path="**/*.exe" min-matches="1" max-matches="unbounded" />
  //   <include path="**/*.node" min-matches="1" max-matches="unbounded" />
  //   <include path="**/*.dll" min-matches="0" max-matches="unbounded" />
  // When uniqueFiles === 0, every PE hit the verified cache and the workflow skips Request 1 entirely.
  if (uniqueFiles > 0) {
    // **/*.node min-matches="1": promote the smallest cached .node when none is staged.
    if (stagedNodeFiles === 0 && smallestCachedNode !== null) {
      const { arch, relPath, sourcePath, cacheFile, size } = smallestCachedNode
      const stagedPath = `${arch}/${relPath}`
      const destPath = fromPosixPath(outputDir, stagedPath)
      mkdirSync(dirname(destPath), { recursive: true })
      copyFileSync(sourcePath, destPath)
      entries[arch][relPath] = { source: 'signed', stagedPath, cacheFile }
      uniqueFiles += 1
      cachedFiles -= 1
      cachedBytes -= size
    }
    // **/*.exe min-matches="1": promote the smallest cached .exe (never 250 MB Orca.exe if a smaller helper exists).
    if (stagedExeFiles === 0 && smallestCachedExe !== null) {
      const { arch, relPath, sourcePath, cacheFile, size } = smallestCachedExe
      const stagedPath = `${arch}/${relPath}`
      const destPath = fromPosixPath(outputDir, stagedPath)
      mkdirSync(dirname(destPath), { recursive: true })
      copyFileSync(sourcePath, destPath)
      entries[arch][relPath] = { source: 'signed', stagedPath, cacheFile }
      uniqueFiles += 1
      cachedFiles -= 1
      cachedBytes -= size
    }
  }

  const needsSigning = uniqueFiles > 0
  const stats = { uniqueFiles, dedupedFiles, dedupedBytes, cachedFiles, cachedBytes }
  writeFileSync(
    manifestPath,
    `${JSON.stringify({ version: 2, arches, needsSigning, stats, entries }, null, 2)}\n`
  )
  return { needsSigning, ...stats }
}

/**
 * Deletes cache entries not referenced by the current release manifest when all supported
 * architectures are active. Partial-arch manifests (e.g. x64-only when Windows ARM64 is off)
 * skip pruning so cached signed PEs for the inactive architecture remain available in the GHA fallback cache.
 */
export function pruneSignedPeCache({ manifestPath, cacheDir }) {
  if (!existsSync(cacheDir)) {
    return { removedFiles: 0, keptFiles: 0 }
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (
    Array.isArray(manifest.arches) &&
    ![...SUPPORTED_ARCHES].every((arch) => manifest.arches.includes(arch))
  ) {
    const keptFiles = readdirSync(cacheDir, { withFileTypes: true }).filter((e) =>
      e.isFile()
    ).length
    return { removedFiles: 0, keptFiles, skipped: true }
  }
  const activeCacheFiles = new Set()
  for (const archEntries of Object.values(manifest.entries ?? {})) {
    for (const entry of Object.values(archEntries ?? {})) {
      if (entry?.cacheFile) {
        activeCacheFiles.add(entry.cacheFile)
      }
    }
  }
  let removedFiles = 0
  let keptFiles = 0
  for (const entry of readdirSync(cacheDir, { withFileTypes: true })) {
    const fullPath = join(cacheDir, entry.name)
    if (!entry.isFile() || !activeCacheFiles.has(entry.name)) {
      rmSync(fullPath, { recursive: true, force: true })
      removedFiles += 1
    } else {
      keptFiles += 1
    }
  }
  return { removedFiles, keptFiles }
}

const isCliInvocation =
  Boolean(process.argv[1]) &&
  realpathSync(import.meta.filename) === realpathSync(resolve(process.argv[1]))

if (isCliInvocation) {
  const [command, ...rawArgs] = process.argv.slice(2)
  if (command === 'combine') {
    const positional = []
    let hasArchesFlag = false
    let archesArg
    for (let i = 0; i < rawArgs.length; i += 1) {
      if (rawArgs[i] === '--arches') {
        hasArchesFlag = true
        archesArg = rawArgs[i + 1] ?? ''
        i += 1
        continue
      }
      positional.push(rawArgs[i])
    }
    const [inputDir, outputDir, manifestPath, listOutputDir, cacheDir] = positional
    if (!inputDir || !outputDir || !manifestPath) {
      process.stderr.write(
        'Usage: windows-inner-signing-batch.mjs combine <inputDir> <outputDir> <manifestPath> [listOutputDir] [cacheDir] [--arches x64,arm64]\n'
      )
      process.exit(2)
    }
    const arches = parseArchesArg(hasArchesFlag ? archesArg : undefined)
    const { needsSigning, uniqueFiles, dedupedFiles, dedupedBytes, cachedFiles, cachedBytes } =
      combineInnerSigningBatch({
        inputDir: resolve(inputDir),
        outputDir: resolve(outputDir),
        manifestPath: resolve(manifestPath),
        listOutputDir: listOutputDir ? resolve(listOutputDir) : undefined,
        cacheDir: cacheDir ? resolve(cacheDir) : undefined,
        arches
      })
    console.log(
      `[windows-inner-signing-batch] ${needsSigning ? `staged ${uniqueFiles} unique PE file(s)` : 'all inner PE files hit cache (skipping SignPath inner request)'} across ${arches.join('+')} ` +
        `(reused ${cachedFiles} cached signed file(s), -${(cachedBytes / (1024 * 1024)).toFixed(2)} MiB; ` +
        `deduplicated ${dedupedFiles} identical file(s), -${(dedupedBytes / (1024 * 1024)).toFixed(2)} MiB)`
    )
  } else if (command === 'prune-cache') {
    const [manifestPath, cacheDir] = rawArgs
    if (!manifestPath || !cacheDir) {
      process.stderr.write(
        'Usage: windows-inner-signing-batch.mjs prune-cache <manifestPath> <cacheDir>\n'
      )
      process.exit(2)
    }
    const { removedFiles, keptFiles, skipped } = pruneSignedPeCache({
      manifestPath: resolve(manifestPath),
      cacheDir: resolve(cacheDir)
    })
    console.log(
      skipped
        ? `[windows-inner-signing-batch] skipped pruning partial-arch cache (${keptFiles} cached file(s) preserved)`
        : `[windows-inner-signing-batch] pruned ${removedFiles} stale cached PE file(s); kept ${keptFiles} active file(s)`
    )
  } else {
    process.stderr.write('Usage: windows-inner-signing-batch.mjs <combine|prune-cache> ...\n')
    process.exit(2)
  }
}
