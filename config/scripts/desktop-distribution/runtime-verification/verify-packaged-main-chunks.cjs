const { createHash } = require('node:crypto')
const {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} = require('node:fs')
const { dirname, join, posix, relative, resolve, sep } = require('node:path')

// Must stay aligned with config/build-plugins/main-chunk-groups.ts.
const UNPACKED_CHUNK_PREFIX = 'node-'
const {
  maxUnpackedMainChunks: MAX_UNPACKED_MAIN_CHUNKS
} = require('../../../build-plugins/main-chunk-budget.json')

const TAG = '[verify-packaged-main-chunks]'
const PICKLE_PREAMBLE_BYTES = 16
const HEADER_PICKLE_OFFSET = 8
const MAX_ASAR_HEADER_PICKLE_BYTES = 64 * 1024 * 1024
const DECIMAL_OFFSET_RE = /^\d+$/
const RELATIVE_LOAD_RE = /\b(?:require|import)\(\s*([`'"])(\.[^`'"]+)\1\s*\)/g
const PACKED_JOURNAL_ENTRY_FILES = ['journal-sql-worker-entry.js', 'journal-sql-reader-entry.js']

function collectJsFiles(dir, acc = [], skipChunksDir = false) {
  if (!existsSync(dir)) {
    return acc
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skipChunksDir && entry.name === 'chunks') {
        continue
      }
      collectJsFiles(full, acc, false)
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      acc.push(resolve(full))
    }
  }
  return acc
}

function resolveRelativeJsTarget(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier)
  for (const candidate of [base, `${base}.js`, join(base, 'index.js')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate
    }
  }
  return null
}

function readExactSync(fd, length, position) {
  if (length === 0) {
    return Buffer.alloc(0)
  }
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const bytesRead = readSync(fd, buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) {
      throw new Error(
        `[verify-packaged-main-chunks] unexpected EOF reading app.asar at byte ${position + offset}`
      )
    }
    offset += bytesRead
  }
  return buffer
}

function openAsarArchive(asarPath) {
  if (!existsSync(asarPath)) {
    throw new Error(`[verify-packaged-main-chunks] missing packaged archive: ${asarPath}`)
  }
  const fd = openSync(asarPath, 'r')
  try {
    const fileSize = fstatSync(fd).size
    if (fileSize < PICKLE_PREAMBLE_BYTES) {
      throw new Error(`[verify-packaged-main-chunks] truncated app.asar (${fileSize} bytes)`)
    }
    const preamble = readExactSync(fd, PICKLE_PREAMBLE_BYTES, 0)
    const sizePicklePayload = preamble.readUInt32LE(0)
    const headerPickleSize = preamble.readUInt32LE(4)
    const headerPayloadSize = preamble.readUInt32LE(8)
    const jsonLength = preamble.readUInt32LE(12)
    if (
      sizePicklePayload !== 4 ||
      headerPickleSize < 8 ||
      headerPickleSize > MAX_ASAR_HEADER_PICKLE_BYTES ||
      headerPickleSize > fileSize - HEADER_PICKLE_OFFSET ||
      headerPayloadSize < 4 ||
      headerPayloadSize > headerPickleSize - 4 ||
      jsonLength === 0 ||
      jsonLength + 4 > headerPayloadSize ||
      jsonLength + 8 > headerPickleSize
    ) {
      throw new Error(
        `[verify-packaged-main-chunks] invalid app.asar header (${headerPickleSize}/${fileSize})`
      )
    }
    const headerBuf = readExactSync(fd, jsonLength, PICKLE_PREAMBLE_BYTES)
    const header = JSON.parse(headerBuf.toString('utf8'))
    if (
      !header ||
      typeof header !== 'object' ||
      !header.files ||
      typeof header.files !== 'object'
    ) {
      throw new Error('[verify-packaged-main-chunks] invalid app.asar header JSON')
    }
    return {
      fd,
      fileSize,
      filesOffset: HEADER_PICKLE_OFFSET + headerPickleSize,
      header,
      close: () => closeSync(fd)
    }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function lookupAsarEntry(header, posixRelPath) {
  if (
    !posixRelPath ||
    posixRelPath.startsWith('/') ||
    posixRelPath === '..' ||
    posixRelPath.startsWith('../')
  ) {
    return null
  }
  let node = header
  for (const segment of posixRelPath.split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      return null
    }
    if (!node || typeof node !== 'object' || !node.files || !Object.hasOwn(node.files, segment)) {
      return null
    }
    node = node.files[segment]
  }
  return node
}

function readPackedAsarEntryBytes(archive, label, entry, requireIntegrity) {
  if (!entry || typeof entry !== 'object' || entry.files || entry.unpacked || entry.link) {
    throw new Error(`[verify-packaged-main-chunks] ${label} must be packed inside app.asar`)
  }
  if (
    typeof entry.offset !== 'string' ||
    !DECIMAL_OFFSET_RE.test(entry.offset) ||
    typeof entry.size !== 'number'
  ) {
    throw new Error(`[verify-packaged-main-chunks] ${label} has invalid ASAR offset or size`)
  }
  const offset = Number(entry.offset)
  const size = entry.size
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    archive.filesOffset + offset + size > archive.fileSize
  ) {
    throw new Error(`[verify-packaged-main-chunks] ${label} exceeds app.asar bounds`)
  }
  const bytes = readExactSync(archive.fd, size, archive.filesOffset + offset)
  let verifiedByIntegrity = false
  if (entry.integrity !== undefined) {
    if (
      !entry.integrity ||
      typeof entry.integrity !== 'object' ||
      entry.integrity.algorithm !== 'SHA256' ||
      typeof entry.integrity.hash !== 'string'
    ) {
      throw new Error(`[verify-packaged-main-chunks] ${label} has invalid ASAR integrity metadata`)
    }
    const actualHash = createHash('sha256').update(bytes).digest('hex')
    if (actualHash !== entry.integrity.hash) {
      throw new Error(
        `${TAG} ${label} SHA-256 mismatch (expected ${entry.integrity.hash}, got ${actualHash})`
      )
    }
    verifiedByIntegrity = true
  } else if (requireIntegrity) {
    throw new Error(`[verify-packaged-main-chunks] ${label} is missing ASAR integrity metadata`)
  }
  return { bytes, verifiedByIntegrity }
}

function getAsarMainChunksEntries(header) {
  const chunksDir = lookupAsarEntry(header, 'out/main/chunks')
  if (!chunksDir || typeof chunksDir !== 'object' || !chunksDir.files) {
    throw new Error('[verify-packaged-main-chunks] missing out/main/chunks inside app.asar')
  }
  return chunksDir.files
}

function assertSafeChunkName(name) {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new Error(`[verify-packaged-main-chunks] invalid chunk filename in app.asar: "${name}"`)
  }
}

/**
 * Mirrors packed `out/main/chunks/node-*.js` chunks from app.asar into
 * `app.asar.unpacked/out/main/chunks/` for plain-Node/CLI/daemon entries while Electron main
 * and its packed worker threads read them from the open app.asar file descriptor.
 */
function mirrorPackagedNodeMainChunks(resourcesDir, options = {}) {
  const requireIntegrity = options.requireIntegrity ?? process.platform === 'darwin'
  const unpackedChunksDir = resolve(resourcesDir, 'app.asar.unpacked', 'out', 'main', 'chunks')
  const archive = openAsarArchive(join(resourcesDir, 'app.asar'))
  try {
    const asarChunkEntries = getAsarMainChunksEntries(archive.header)
    mkdirSync(unpackedChunksDir, { recursive: true })
    let mirroredCount = 0
    for (const [name, entry] of Object.entries(asarChunkEntries)) {
      if (!name.endsWith('.js') || !name.startsWith(UNPACKED_CHUNK_PREFIX)) {
        continue
      }
      assertSafeChunkName(name)
      const { bytes } = readPackedAsarEntryBytes(
        archive,
        `out/main/chunks/${name}`,
        entry,
        requireIntegrity
      )
      writeFileSync(join(unpackedChunksDir, name), bytes)
      mirroredCount += 1
    }
    if (mirroredCount === 0) {
      throw new Error(
        `[verify-packaged-main-chunks] found 0 packed ${UNPACKED_CHUNK_PREFIX}*.js chunks`
      )
    }
    console.log(
      `[verify-packaged-main-chunks] mirrored ${mirroredCount} ${UNPACKED_CHUNK_PREFIX}*.js files`
    )
    return mirroredCount
  } finally {
    archive.close()
  }
}

function resolvePackedAsarTarget(header, fromPosixPath, specifier) {
  const base = posix.normalize(posix.join(posix.dirname(fromPosixPath), specifier))
  if (base === '..' || base.startsWith('../')) {
    return null
  }
  for (const candidate of [base, `${base}.js`, `${base}/index.js`]) {
    const entry = lookupAsarEntry(header, candidate)
    if (entry && typeof entry === 'object' && !entry.files) {
      return { path: candidate, entry }
    }
  }
  return null
}

function verifyPackedEntriesClosure(archive, entryPosixPaths, requireIntegrity) {
  const visited = new Set()
  const pending = [...entryPosixPaths]
  const issues = []
  while (pending.length > 0) {
    const relPath = pending.pop()
    if (visited.has(relPath)) {
      continue
    }
    visited.add(relPath)
    const entry = lookupAsarEntry(archive.header, relPath)
    const { bytes } = readPackedAsarEntryBytes(archive, relPath, entry, requireIntegrity)
    for (const match of bytes.toString('utf8').matchAll(RELATIVE_LOAD_RE)) {
      const specifier = match[2]
      const target = resolvePackedAsarTarget(archive.header, relPath, specifier)
      if (!target) {
        issues.push(`${relPath} -> ${specifier} (missing from app.asar)`)
        continue
      }
      if (target.path.endsWith('.js')) {
        if (target.entry.unpacked || target.entry.link || target.entry.files) {
          issues.push(`${relPath} -> ${specifier} (${target.path} is not packed inside app.asar)`)
        } else if (!visited.has(target.path)) {
          pending.push(target.path)
        }
      }
    }
  }
  if (issues.length > 0) {
    throw new Error(
      `${TAG} packed journal entry has bad target(s):\n  ${issues.slice(0, 20).join('\n  ')}`
    )
  }
  return visited.size
}

/**
 * Packaging guard: verifies desktop main JS chunks and journal entries stay packed inside app.asar,
 * `node-*.js` chunks are identically mirrored on disk, non-JS ?asset&asarUnpack assets remain
 * unpacked on disk, unpacked JS chunk count stays within budget, and unpacked entries resolve on disk.
 */
function verifyPackagedMainChunks(resourcesDir, options = {}) {
  const requireIntegrity = options.requireIntegrity ?? process.platform === 'darwin'
  const builtChunksDir =
    options.builtChunksDir === undefined
      ? resolve(__dirname, '../../../../out/main/chunks')
      : options.builtChunksDir
  const unpackedOutDir = resolve(resourcesDir, 'app.asar.unpacked', 'out')
  const unpackedMainDir = join(unpackedOutDir, 'main')
  const unpackedChunksDir = join(unpackedMainDir, 'chunks')

  const chunkFiles = existsSync(unpackedChunksDir)
    ? readdirSync(unpackedChunksDir).filter((name) => name.endsWith('.js'))
    : []

  const nonNodeChunks = chunkFiles.filter((name) => !name.startsWith(UNPACKED_CHUNK_PREFIX))
  if (nonNodeChunks.length > 0) {
    throw new Error(
      `[verify-packaged-main-chunks] non-${UNPACKED_CHUNK_PREFIX}* chunk(s) unpacked on disk: ` +
        `${nonNodeChunks.slice(0, 10).join(', ')} — desktop main chunks must stay inside app.asar`
    )
  }

  if (chunkFiles.length > MAX_UNPACKED_MAIN_CHUNKS) {
    throw new Error(
      `[verify-packaged-main-chunks] unpacked main chunk count ${chunkFiles.length} exceeds ` +
        `budget ${MAX_UNPACKED_MAIN_CHUNKS}: ${chunkFiles.join(', ')}`
    )
  }

  const archive = openAsarArchive(join(resourcesDir, 'app.asar'))
  let unpackedAssetCount = 0
  let packedJournalClosureCount = 0
  try {
    const asarChunkEntries = getAsarMainChunksEntries(archive.header)
    const missingAssets = []
    const expectedNodeChunks = new Set()
    for (const [name, entry] of Object.entries(asarChunkEntries)) {
      if ((entry && entry.files) || name.endsWith('.map')) {
        continue
      }
      if (!name.endsWith('.js')) {
        if (!entry?.unpacked || !existsSync(join(unpackedChunksDir, name))) {
          missingAssets.push(name)
        } else {
          unpackedAssetCount += 1
        }
        continue
      }
      if (!name.startsWith(UNPACKED_CHUNK_PREFIX)) {
        continue
      }
      assertSafeChunkName(name)
      const { bytes: packedBytes, verifiedByIntegrity } = readPackedAsarEntryBytes(
        archive,
        `out/main/chunks/${name}`,
        entry,
        requireIntegrity
      )
      const diskPath = join(unpackedChunksDir, name)
      if (!existsSync(diskPath) || !readFileSync(diskPath).equals(packedBytes)) {
        throw new Error(
          `[verify-packaged-main-chunks] mirrored chunk ${name} missing or mismatched on disk`
        )
      }
      let verifiedByBuiltChunk = false
      const builtPath = builtChunksDir ? join(builtChunksDir, name) : null
      if (builtPath && existsSync(builtPath)) {
        if (!readFileSync(builtPath).equals(packedBytes)) {
          throw new Error(
            `[verify-packaged-main-chunks] mirrored chunk ${name} does not match ${builtPath}`
          )
        }
        verifiedByBuiltChunk = true
      }
      if (!verifiedByIntegrity && !verifiedByBuiltChunk) {
        throw new Error(
          `${TAG} cannot verify mirrored chunk ${name}: no ASAR integrity or built chunk`
        )
      }
      expectedNodeChunks.add(name)
    }
    if (missingAssets.length > 0) {
      throw new Error(
        `[verify-packaged-main-chunks] non-JS asset(s) in out/main/chunks were not unpacked: ` +
          `${missingAssets.slice(0, 20).join(', ')}`
      )
    }
    if (expectedNodeChunks.size === 0) {
      throw new Error(
        `[verify-packaged-main-chunks] found 0 packed ${UNPACKED_CHUNK_PREFIX}*.js chunks`
      )
    }
    const unexpectedChunks = chunkFiles.filter((name) => !expectedNodeChunks.has(name))
    if (unexpectedChunks.length > 0) {
      throw new Error(
        `[verify-packaged-main-chunks] unexpected ${UNPACKED_CHUNK_PREFIX}*.js chunk(s) on disk: ` +
          `${unexpectedChunks.slice(0, 10).join(', ')}`
      )
    }
    for (const entryName of PACKED_JOURNAL_ENTRY_FILES) {
      const unpackedEntryPath = join(unpackedMainDir, entryName)
      if (existsSync(unpackedEntryPath)) {
        throw new Error(
          `[verify-packaged-main-chunks] ${entryName} must stay packed inside app.asar`
        )
      }
    }
    packedJournalClosureCount = verifyPackedEntriesClosure(
      archive,
      PACKED_JOURNAL_ENTRY_FILES.map((name) => `out/main/${name}`),
      requireIntegrity
    )
  } finally {
    archive.close()
  }

  const entryFiles = collectJsFiles(unpackedMainDir, [], true)
  const visited = new Set()
  const pending = [...entryFiles]
  const missing = []

  while (pending.length > 0) {
    const file = pending.pop()
    if (visited.has(file)) {
      continue
    }
    visited.add(file)
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(RELATIVE_LOAD_RE)) {
      const specifier = match[2]
      const target = resolveRelativeJsTarget(file, specifier)
      if (!target) {
        missing.push(`${relative(unpackedOutDir, file)} -> ${specifier}`)
        continue
      }
      if (
        target.endsWith('.js') &&
        (target === unpackedOutDir || target.startsWith(`${unpackedOutDir}${sep}`)) &&
        !visited.has(target)
      ) {
        pending.push(target)
      }
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `[verify-packaged-main-chunks] unpacked entry references missing file(s) on disk ` +
        `(likely packed inside app.asar):\n  ${missing.slice(0, 20).join('\n  ')}`
    )
  }

  console.log(
    `[verify-packaged-main-chunks] OK — ${chunkFiles.length} mirrored JS chunk(s), ` +
      `${unpackedAssetCount} unpacked asset(s), ${packedJournalClosureCount} packed journal ` +
      `file(s), ${entryFiles.length} unpacked entries verified`
  )
}

module.exports = {
  MAX_UNPACKED_MAIN_CHUNKS,
  UNPACKED_CHUNK_PREFIX,
  mirrorPackagedNodeMainChunks,
  verifyPackagedMainChunks
}
