const {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync
} = require('node:fs')
const { dirname, join, relative, resolve, sep } = require('node:path')

// Must stay aligned with config/build-plugins/main-chunk-groups.ts.
const UNPACKED_CHUNK_PREFIX = 'node-'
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

function readAsarMainChunksEntries(resourcesDir) {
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
    const header = JSON.parse(headerBuf.toString('utf8'))
    const chunksNode = header?.files?.out?.files?.main?.files?.chunks?.files
    return chunksNode && typeof chunksNode === 'object' ? chunksNode : null
  } finally {
    closeSync(fd)
  }
}

/**
 * Packaging guard: verifies desktop main JS chunks stay packed inside app.asar,
 * non-JS ?asset&asarUnpack assets in out/main/chunks remain unpacked on disk,
 * unpacked JS chunk count stays within budget, and every unpacked entry in
 * app.asar.unpacked/out/main resolves all relative imports on disk.
 */
function verifyPackagedMainChunks(resourcesDir) {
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

  // Confirm every non-JS asset emitted into out/main/chunks (e.g. ?asset&asarUnpack) is unpacked on disk.
  const asarChunkEntries = readAsarMainChunksEntries(resourcesDir)
  let unpackedAssetCount = 0
  if (asarChunkEntries) {
    const missingAssets = []
    for (const [name, entry] of Object.entries(asarChunkEntries)) {
      if (entry && entry.files) {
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
  verifyPackagedMainChunks
}
