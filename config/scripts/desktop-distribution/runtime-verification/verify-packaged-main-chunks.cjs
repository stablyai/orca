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

function fail(message) {
  throw new Error(`${TAG} ${message}`)
}

function readExactSync(fd, length, position) {
  if (length === 0) {
    return Buffer.alloc(0)
  }
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const n = readSync(fd, buffer, offset, length - offset, position + offset)
    if (n === 0) {
      fail(`unexpected EOF reading app.asar at byte ${position + offset}`)
    }
    offset += n
  }
  return buffer
}

function openAsarArchive(asarPath) {
  if (!existsSync(asarPath)) {
    fail(`missing packaged archive: ${asarPath}`)
  }
  const fd = openSync(asarPath, 'r')
  try {
    const fileSize = fstatSync(fd).size
    if (fileSize < 16) {
      fail(`truncated app.asar (${fileSize} bytes)`)
    }
    const pre = readExactSync(fd, 16, 0)
    const [pSize, hPickle, hPayload, jsonLen] = [0, 4, 8, 12].map((o) => pre.readUInt32LE(o))
    if (
      pSize !== 4 ||
      hPickle < 8 ||
      hPickle > Math.min(MAX_ASAR_HEADER_PICKLE_BYTES, fileSize - 8) ||
      hPayload < 4 ||
      hPayload > hPickle - 4 ||
      jsonLen === 0 ||
      jsonLen + 4 > hPayload ||
      jsonLen + 8 > hPickle
    ) {
      fail(`invalid app.asar header (${hPickle}/${fileSize})`)
    }
    const header = JSON.parse(readExactSync(fd, jsonLen, 16).toString('utf8'))
    if (!header?.files || typeof header.files !== 'object') {
      fail('invalid app.asar header JSON')
    }
    return { fd, fileSize, filesOffset: 8 + hPickle, header, close: () => closeSync(fd) }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function lookupAsarEntry(header, relPath) {
  if (!relPath || relPath.startsWith('/') || relPath === '..' || relPath.startsWith('../')) {
    return null
  }
  let node = header
  for (const seg of relPath.split('/')) {
    if (!seg || seg === '.' || seg === '..' || !node?.files || !Object.hasOwn(node.files, seg)) {
      return null
    }
    node = node.files[seg]
  }
  return node
}

function readPackedAsarEntryBytes(archive, label, entry, requireIntegrity) {
  if (!entry || typeof entry !== 'object' || entry.files || entry.unpacked || entry.link) {
    fail(`${label} must be packed inside app.asar`)
  }
  const offset =
    typeof entry.offset === 'string' && DECIMAL_OFFSET_RE.test(entry.offset)
      ? Number(entry.offset)
      : -1
  const size = typeof entry.size === 'number' ? entry.size : -1
  const validBounds =
    Number.isSafeInteger(offset) &&
    Number.isSafeInteger(size) &&
    offset >= 0 &&
    size >= 0 &&
    archive.filesOffset + offset + size <= archive.fileSize
  if (!validBounds) {
    fail(`${label} has invalid or out-of-bounds ASAR offset/size`)
  }
  const bytes = readExactSync(archive.fd, size, archive.filesOffset + offset)
  let verifiedByIntegrity = false
  if (entry.integrity !== undefined) {
    const { algorithm, hash } = entry.integrity ?? {}
    if (algorithm !== 'SHA256' || typeof hash !== 'string') {
      fail(`${label} has invalid ASAR integrity metadata`)
    }
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== hash) {
      fail(`${label} SHA-256 mismatch (${actual} !== ${hash})`)
    }
    verifiedByIntegrity = true
  } else if (requireIntegrity) {
    fail(`${label} is missing ASAR integrity metadata`)
  }
  return { bytes, verifiedByIntegrity }
}

function readPackedNodeChunks(archive, requireIntegrity) {
  const dir = lookupAsarEntry(archive.header, 'out/main/chunks')
  if (!dir?.files || typeof dir.files !== 'object') {
    fail('missing out/main/chunks inside app.asar')
  }
  const chunks = []
  for (const [name, entry] of Object.entries(dir.files)) {
    if (!name.endsWith('.js') || !name.startsWith(UNPACKED_CHUNK_PREFIX)) {
      continue
    }
    if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      fail(`invalid chunk filename in app.asar: "${name}"`)
    }
    const label = `out/main/chunks/${name}`
    chunks.push({ name, ...readPackedAsarEntryBytes(archive, label, entry, requireIntegrity) })
  }
  if (chunks.length === 0) {
    fail(`found 0 packed ${UNPACKED_CHUNK_PREFIX}*.js chunks`)
  }
  return { dirEntries: dir.files, chunks }
}

/** Mirrors packed `node-*.js` chunks to disk while Electron reads app.asar. */
function mirrorPackagedNodeMainChunks(resourcesDir, options = {}) {
  const requireIntegrity = options.requireIntegrity ?? process.platform === 'darwin'
  const outDir = resolve(resourcesDir, 'app.asar.unpacked', 'out', 'main', 'chunks')
  const archive = openAsarArchive(join(resourcesDir, 'app.asar'))
  try {
    mkdirSync(outDir, { recursive: true })
    const { chunks } = readPackedNodeChunks(archive, requireIntegrity)
    for (const { name, bytes } of chunks) {
      writeFileSync(join(outDir, name), bytes)
    }
    console.log(`${TAG} mirrored ${chunks.length} ${UNPACKED_CHUNK_PREFIX}*.js files`)
    return chunks.length
  } finally {
    archive.close()
  }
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
    for (const [, , spec] of bytes.toString('utf8').matchAll(RELATIVE_LOAD_RE)) {
      const base = posix.normalize(posix.join(posix.dirname(relPath), spec))
      const cands =
        base === '..' || base.startsWith('../') ? [] : [base, `${base}.js`, `${base}/index.js`]
      const hitPath = cands.find((c) => {
        const hit = lookupAsarEntry(archive.header, c)
        return Boolean(hit && typeof hit === 'object' && !hit.files)
      })
      const hit = hitPath ? lookupAsarEntry(archive.header, hitPath) : null
      if (!hit) {
        issues.push(`${relPath} -> ${spec} (missing from app.asar)`)
      } else if (hitPath.endsWith('.js')) {
        if (hit.unpacked || hit.link || hit.files) {
          issues.push(`${relPath} -> ${spec} (${hitPath} is unpacked)`)
        } else if (!visited.has(hitPath)) {
          pending.push(hitPath)
        }
      }
    }
  }
  if (issues.length > 0) {
    fail(`packed journal entry has bad target(s):\n  ${issues.slice(0, 20).join('\n  ')}`)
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
      `[verify-packaged-main-chunks] found non-${UNPACKED_CHUNK_PREFIX}* chunk(s) unpacked on disk: ` +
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
    const { dirEntries, chunks } = readPackedNodeChunks(archive, requireIntegrity)
    const missingAssets = []
    for (const [name, entry] of Object.entries(dirEntries)) {
      if ((entry && entry.files) || name.endsWith('.js') || name.endsWith('.map')) {
        continue
      }
      if (!entry?.unpacked || !existsSync(join(unpackedChunksDir, name))) {
        missingAssets.push(name)
      } else {
        unpackedAssetCount += 1
      }
    }
    if (missingAssets.length > 0) {
      fail(`unpacked asset(s) missing in out/main/chunks: ${missingAssets.slice(0, 20).join(', ')}`)
    }
    const expectedNodeChunks = new Set()
    for (const { name, bytes, verifiedByIntegrity } of chunks) {
      const diskPath = join(unpackedChunksDir, name)
      if (!existsSync(diskPath) || !readFileSync(diskPath).equals(bytes)) {
        fail(`mirrored chunk ${name} missing or mismatched on disk`)
      }
      const builtPath = builtChunksDir ? join(builtChunksDir, name) : null
      const hasBuilt = builtPath !== null && existsSync(builtPath)
      if (hasBuilt && !readFileSync(builtPath).equals(bytes)) {
        fail(`mirrored chunk ${name} does not match ${builtPath}`)
      }
      if (!verifiedByIntegrity && !hasBuilt) {
        fail(`cannot verify mirrored chunk ${name}: no ASAR integrity or built chunk`)
      }
      expectedNodeChunks.add(name)
    }
    const unexpected = chunkFiles.filter((name) => !expectedNodeChunks.has(name))
    if (unexpected.length > 0) {
      fail(`unexpected ${UNPACKED_CHUNK_PREFIX}*.js chunks: ${unexpected.slice(0, 10).join(', ')}`)
    }
    for (const entryName of PACKED_JOURNAL_ENTRY_FILES) {
      if (existsSync(join(unpackedMainDir, entryName))) {
        fail(`${entryName} must stay packed inside app.asar`)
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
    `${TAG} OK — ${chunkFiles.length} mirrored JS chunk(s), ${unpackedAssetCount} unpacked ` +
      `asset(s), ${packedJournalClosureCount} packed journal file(s), ${entryFiles.length} entries`
  )
}

module.exports = {
  MAX_UNPACKED_MAIN_CHUNKS,
  UNPACKED_CHUNK_PREFIX,
  mirrorPackagedNodeMainChunks,
  verifyPackagedMainChunks
}
