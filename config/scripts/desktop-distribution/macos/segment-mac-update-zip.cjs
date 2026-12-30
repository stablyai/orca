const { closeSync, openSync, readFileSync, renameSync, rmSync, writeSync } = require('node:fs')
const { promisify } = require('node:util')
const { constants, crc32, deflateRaw, inflateRawSync } = require('node:zlib')
const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap')

const deflateRawAsync = promisify(deflateRaw)

const LOCAL_HEADER_SIGNATURE = 0x04034b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50
const END_OF_CENTRAL_DIRECTORY_SIZE = 22
const DEFLATE_METHOD = 8
const DATA_DESCRIPTOR_FLAG = 0x8

const AVERAGE_SEGMENT_BITS = 17
const MIN_SEGMENT_SIZE = 2 ** (AVERAGE_SEGMENT_BITS - 2)
const MAX_SEGMENT_SIZE = 2 ** (AVERAGE_SEGMENT_BITS + 2)
const SEGMENTS_IN_FLIGHT = 32

// Changing this table or the segment sizes moves every boundary, so the next update is a full download.
const GEAR_TABLE = createGearTable()

function createGearTable() {
  const table = new Uint32Array(256)
  let state = 0x9e3779b9
  for (let index = 0; index < table.length; index += 1) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    table[index] = state >>> 0
  }
  return table
}

/** Cut where the content says so, so an insertion moves only the boundaries next to it. */
function splitAtContentBoundaries(content) {
  const segments = []
  let start = 0
  let hash = 0
  for (let index = 0; index < content.length; index += 1) {
    hash = ((hash << 1) + GEAR_TABLE[content[index]]) | 0
    const size = index - start + 1
    const atBoundary = size >= MIN_SEGMENT_SIZE && hash >>> (32 - AVERAGE_SEGMENT_BITS) === 0
    if (atBoundary || size >= MAX_SEGMENT_SIZE) {
      segments.push(content.subarray(start, index + 1))
      start = index + 1
      hash = 0
    }
  }
  if (start < content.length || segments.length === 0) {
    segments.push(content.subarray(start))
  }
  return segments
}

/** One standard deflate stream whose segments never refer back to each other. */
async function deflateInSegments(content) {
  const segments = splitAtContentBoundaries(content)
  const compressed = []
  for (let first = 0; first < segments.length; first += SEGMENTS_IN_FLIGHT) {
    const batch = segments.slice(first, first + SEGMENTS_IN_FLIGHT).map((segment, offset) =>
      deflateRawAsync(segment, {
        level: constants.Z_BEST_COMPRESSION,
        finishFlush:
          first + offset === segments.length - 1 ? constants.Z_FINISH : constants.Z_FULL_FLUSH
      })
    )
    compressed.push(...(await Promise.all(batch)))
  }
  return Buffer.concat(compressed)
}

function readZipEntries(zip) {
  const end = zip.length - END_OF_CENTRAL_DIRECTORY_SIZE
  // `zip` writes no archive comment; Zip64 marks its fields with all ones.
  if (end < 0 || zip.readUInt32LE(end) !== END_OF_CENTRAL_DIRECTORY_SIGNATURE) {
    throw new Error('Expected a zip without an archive comment')
  }
  const entryCount = zip.readUInt16LE(end + 10)
  let position = zip.readUInt32LE(end + 16)
  if (entryCount === 0xffff || position === 0xffffffff) {
    throw new Error('Zip64 archives are not supported')
  }
  const entries = []
  for (let index = 0; index < entryCount; index += 1) {
    if (zip.readUInt32LE(position) !== CENTRAL_HEADER_SIGNATURE) {
      throw new Error(`Invalid central directory entry at ${position}`)
    }
    const nameEnd = position + 46 + zip.readUInt16LE(position + 28)
    const headerEnd = nameEnd + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32)
    const localStart = zip.readUInt32LE(position + 42)
    if (zip.readUInt32LE(localStart) !== LOCAL_HEADER_SIGNATURE) {
      throw new Error(`Invalid local header at ${localStart}`)
    }
    const dataStart =
      localStart + 30 + zip.readUInt16LE(localStart + 26) + zip.readUInt16LE(localStart + 28)
    entries.push({
      name: zip.toString('utf8', position + 46, nameEnd),
      method: zip.readUInt16LE(position + 10),
      checksum: zip.readUInt32LE(position + 16),
      size: zip.readUInt32LE(position + 24),
      centralHeader: Buffer.from(zip.subarray(position, headerEnd)),
      localHeader: Buffer.from(zip.subarray(localStart, dataStart)),
      data: zip.subarray(dataStart, dataStart + zip.readUInt32LE(position + 20))
    })
    position = headerEnd
  }
  return { entries, endRecord: Buffer.from(zip.subarray(end)) }
}

function assertInflatesTo(entry, data) {
  const content = inflateRawSync(data)
  if (content.length !== entry.size || crc32(content) !== entry.checksum) {
    throw new Error(`Checksum mismatch for ${entry.name}`)
  }
  return content
}

/** Rewrite only the compressed bytes; names, modes, symlinks and timestamps stay as `zip` wrote them. */
async function writeSegmentedZip(inputPath, outputPath) {
  const { entries, endRecord } = readZipEntries(readFileSync(inputPath))
  const output = openSync(outputPath, 'w')
  let offset = 0
  const write = (bytes) => {
    let written = 0
    while (written < bytes.length) {
      written += writeSync(output, bytes, written)
    }
    offset += bytes.length
  }
  try {
    for (const entry of entries) {
      let { data } = entry
      if (entry.method === DEFLATE_METHOD) {
        data = await deflateInSegments(assertInflatesTo(entry, data))
        assertInflatesTo(entry, data)
      }
      const { centralHeader, localHeader } = entry
      const flags = centralHeader.readUInt16LE(8) & ~DATA_DESCRIPTOR_FLAG
      centralHeader.writeUInt16LE(flags, 8)
      centralHeader.writeUInt32LE(data.length, 20)
      centralHeader.writeUInt32LE(offset, 42)
      localHeader.writeUInt16LE(flags, 6)
      localHeader.writeUInt32LE(entry.checksum, 14)
      localHeader.writeUInt32LE(data.length, 18)
      localHeader.writeUInt32LE(entry.size, 22)
      write(localHeader)
      write(data)
    }
    const directoryStart = offset
    for (const { centralHeader } of entries) {
      write(centralHeader)
    }
    endRecord.writeUInt32LE(offset - directoryStart, 12)
    endRecord.writeUInt32LE(directoryStart, 16)
    write(endRecord)
  } finally {
    closeSync(output)
  }
}

/** Recompress the updater zip so a change re-downloads only its own segment, not the rest of its file. */
async function segmentMacUpdateZip(zipPath) {
  const segmentedPath = `${zipPath}.segmented`
  try {
    await writeSegmentedZip(zipPath, segmentedPath)
    renameSync(segmentedPath, zipPath)
  } finally {
    rmSync(segmentedPath, { force: true })
  }
  return buildBlockMap(zipPath, 'gzip', `${zipPath}.blockmap`)
}

module.exports = { segmentMacUpdateZip }
