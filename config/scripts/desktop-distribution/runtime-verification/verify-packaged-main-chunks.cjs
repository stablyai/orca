const {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} = require('node:fs')
const { dirname, join, relative, resolve, sep } = require('node:path')
const asar = require('@electron/asar')

// Must stay aligned with config/build-plugins/main-chunk-groups.ts.
const UNPACKED_CHUNK_PREFIX = 'node-'
const PACKED_JOURNAL_WORKER_ENTRIES = ['journal-sql-worker-entry.js', 'journal-sql-reader-entry.js']
const {
  maxUnpackedMainChunks: MAX_UNPACKED_MAIN_CHUNKS
} = require('../../../build-plugins/main-chunk-budget.json')

const RELATIVE_LOAD_RE = /\b(?:require|import)\(\s*([`'"])(\.[^`'"]+)\1\s*\)/g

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

function readAsarMainEntries(resourcesDir) {
  const asarPath = join(resourcesDir, 'app.asar')
  if (!existsSync(asarPath)) {
    return null
  }
  const fd = openSync(asarPath, 'r')
  try {
    const headerLead = Buffer.alloc(16)
    readSync(fd, headerLead, 0, 16, 0)
    const headerSize = headerLead.readUInt32LE(12)
    const headerBuf = Buffer.alloc(headerSize)
    readSync(fd, headerBuf, 0, headerSize, 16)
    const mainNode = JSON.parse(headerBuf.toString('utf8'))?.files?.out?.files?.main?.files
    return mainNode && typeof mainNode === 'object' ? mainNode : null
  } finally {
    closeSync(fd)
  }
}

function isMirroredNodeChunkName(name) {
  return (
    name.startsWith(UNPACKED_CHUNK_PREFIX) &&
    name.endsWith('.js') &&
    !name.includes('/') &&
    !name.includes('\\')
  )
}

/**
 * Mirrors packed `out/main/chunks/node-*.js` from app.asar into app.asar.unpacked so plain-Node
 * CLI/daemon entries still resolve them on disk while Electron reads them from the open app.asar fd.
 */
function mirrorPackagedNodeMainChunks(resourcesDir) {
  const asarPath = join(resourcesDir, 'app.asar')
  const chunkEntries = readAsarMainEntries(resourcesDir)?.chunks?.files
  if (!chunkEntries || typeof chunkEntries !== 'object') {
    throw new Error(`[mirror-packaged-node-chunks] missing out/main/chunks in ${asarPath}`)
  }
  const unpackedChunksDir = resolve(resourcesDir, 'app.asar.unpacked', 'out', 'main', 'chunks')
  mkdirSync(unpackedChunksDir, { recursive: true })
  let mirrored = 0
  for (const [name, entry] of Object.entries(chunkEntries)) {
    if (!entry || entry.files || !isMirroredNodeChunkName(name)) {
      continue
    }
    if (entry.unpacked) {
      throw new Error(`[mirror-packaged-node-chunks] ${name} must stay packed inside app.asar`)
    }
    writeFileSync(
      join(unpackedChunksDir, name),
      asar.extractFile(asarPath, join('out', 'main', 'chunks', name))
    )
    mirrored += 1
  }
  if (mirrored === 0) {
    throw new Error(`[mirror-packaged-node-chunks] found no packed node-*.js chunks in ${asarPath}`)
  }
  console.log(`[mirror-packaged-node-chunks] OK — mirrored ${mirrored} packed node-*.js chunk(s)`)
}

/**
 * Packaging guard: verifies desktop main JS chunks and journal workers stay packed inside app.asar,
 * mirrored node-*.js chunks on disk match app.asar byte for byte, non-JS ?asset&asarUnpack assets
 * remain unpacked on disk, unpacked JS chunk count stays within budget, and every unpacked entry in
 * app.asar.unpacked/out/main resolves all relative imports on disk.
 */
function verifyPackagedMainChunks(resourcesDir) {
  const asarPath = join(resourcesDir, 'app.asar')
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

  const asarMainEntries = readAsarMainEntries(resourcesDir)
  const asarChunkEntries = asarMainEntries?.chunks?.files
  let unpackedAssetCount = 0
  if (asarMainEntries) {
    for (const entryName of PACKED_JOURNAL_WORKER_ENTRIES) {
      const asarEntry = asarMainEntries[entryName]
      if (!asarEntry || asarEntry.files || asarEntry.unpacked) {
        throw new Error(`[verify-packaged-main-chunks] ${entryName} must be packed inside app.asar`)
      }
      if (existsSync(join(unpackedMainDir, entryName))) {
        throw new Error(`[verify-packaged-main-chunks] ${entryName} must not be unpacked on disk`)
      }
    }
  }
  if (asarChunkEntries && typeof asarChunkEntries === 'object') {
    const missingAssets = []
    const expectedMirrored = new Set()
    for (const [name, entry] of Object.entries(asarChunkEntries)) {
      if (entry?.files) {
        continue
      }
      if (isMirroredNodeChunkName(name)) {
        if (entry?.unpacked) {
          throw new Error(`[verify-packaged-main-chunks] ${name} must be packed inside app.asar`)
        }
        expectedMirrored.add(name)
        const mirroredPath = join(unpackedChunksDir, name)
        if (!existsSync(mirroredPath)) {
          throw new Error(`[verify-packaged-main-chunks] mirrored chunk missing on disk: ${name}`)
        }
        const packed = asar.extractFile(asarPath, join('out', 'main', 'chunks', name))
        if (Buffer.compare(packed, readFileSync(mirroredPath)) !== 0) {
          throw new Error(
            `[verify-packaged-main-chunks] mirrored chunk differs from app.asar: ${name}`
          )
        }
        continue
      }
      if (name.endsWith('.js') || name.endsWith('.map')) {
        continue
      }
      if (!entry?.unpacked || !existsSync(join(unpackedChunksDir, name))) {
        missingAssets.push(name)
      } else {
        unpackedAssetCount += 1
      }
    }
    const extraMirrored = chunkFiles.filter((name) => !expectedMirrored.has(name))
    if (extraMirrored.length > 0) {
      throw new Error(
        `[verify-packaged-main-chunks] unexpected node-*.js chunk(s) on disk: ${extraMirrored.slice(0, 10).join(', ')}`
      )
    }
    if (missingAssets.length > 0) {
      throw new Error(
        `[verify-packaged-main-chunks] non-JS asset(s) in out/main/chunks were not unpacked on disk: ` +
          `${missingAssets.slice(0, 20).join(', ')}`
      )
    }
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
    `[verify-packaged-main-chunks] OK — ${chunkFiles.length} unpacked JS chunk(s), ` +
      `${unpackedAssetCount} unpacked asset(s), ${entryFiles.length} unpacked entries verified on disk`
  )
}

module.exports = {
  MAX_UNPACKED_MAIN_CHUNKS,
  UNPACKED_CHUNK_PREFIX,
  mirrorPackagedNodeMainChunks,
  verifyPackagedMainChunks
}
