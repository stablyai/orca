import type { FileHandle } from 'node:fs/promises'
import { open } from '../../filesystem/asar-transparent-fs'

// Pickle header: uint32 payload size, uint32 header pickle size, uint32 string pickle size, uint32 JSON length.
const PICKLE_PREAMBLE_BYTES = 16
const HEADER_PICKLE_OFFSET = 8
// Guards against reading a non-asar file as a multi-gigabyte header or manifest.
const MAX_HEADER_BYTES = 64 * 1024 * 1024
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024

type AsarPackageEntry = { offset: number; size: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function packageJsonEntry(header: unknown): AsarPackageEntry | null {
  if (!isRecord(header) || !isRecord(header.files)) {
    return null
  }
  const entry = header.files['package.json']
  if (!isRecord(entry) || typeof entry.offset !== 'string' || typeof entry.size !== 'number') {
    return null
  }
  const offset = Number(entry.offset)
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(entry.size) ||
    entry.size <= 0 ||
    entry.size > MAX_PACKAGE_JSON_BYTES
  ) {
    return null
  }
  return { offset, size: entry.size }
}

async function readExact(
  file: FileHandle,
  length: number,
  position: number
): Promise<Buffer | null> {
  const buffer = Buffer.alloc(length)
  let read = 0
  while (read < length) {
    const { bytesRead } = await file.read(buffer, read, length - read, position + read)
    if (bytesRead === 0) {
      return null
    }
    read += bytesRead
  }
  return buffer
}

/**
 * Reads `package.json`'s version straight from an asar archive's current bytes via `original-fs`.
 * Electron's patched `fs` treats `.asar` as a directory and keeps the header parsed at launch, so
 * reading through it fails or returns the previous build's view after an external package upgrade.
 */
export async function readAsarPackageVersion(asarPath: string): Promise<string | null> {
  if (!asarPath.endsWith('.asar')) {
    return null
  }
  let file: FileHandle
  try {
    file = await open(asarPath, 'r')
  } catch {
    return null
  }
  try {
    const preamble = await readExact(file, PICKLE_PREAMBLE_BYTES, 0)
    if (!preamble) {
      return null
    }
    const payloadSize = preamble.readUInt32LE(0)
    const headerPickleSize = preamble.readUInt32LE(4)
    const jsonLength = preamble.readUInt32LE(12)
    if (
      payloadSize !== 4 ||
      headerPickleSize > MAX_HEADER_BYTES ||
      jsonLength === 0 ||
      jsonLength > MAX_HEADER_BYTES ||
      jsonLength + 8 > headerPickleSize
    ) {
      return null
    }
    const headerJson = await readExact(file, jsonLength, PICKLE_PREAMBLE_BYTES)
    if (!headerJson) {
      return null
    }
    const entry = packageJsonEntry(JSON.parse(headerJson.toString('utf8')))
    if (!entry) {
      return null
    }
    const filesOffset = HEADER_PICKLE_OFFSET + headerPickleSize
    const packageJson = await readExact(file, entry.size, filesOffset + entry.offset)
    if (!packageJson) {
      return null
    }
    const manifest: unknown = JSON.parse(packageJson.toString('utf8'))
    return isRecord(manifest) && typeof manifest.version === 'string' && manifest.version.length > 0
      ? manifest.version
      : null
  } catch {
    return null
  } finally {
    await file.close().catch(() => undefined)
  }
}
