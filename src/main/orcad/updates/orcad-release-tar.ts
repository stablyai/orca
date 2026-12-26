import { createReadStream, createWriteStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { extract, Parser, zlibCodecs, type EntryData, type ParserOptions } from 'tar'
import { writeAll } from '../../../shared/archives/archive-file-write'

const TAR_BLOCK_BYTES = 512
const TAR_TIMEOUT_MS = 120_000
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024
const MAX_LISTING_BYTES = 4 * 1024 * 1024
const MAX_METADATA_BYTES = 64 * 1024
const TAR_OPTIONS = { strict: true, maxMetaEntrySize: MAX_METADATA_BYTES } satisfies ParserOptions
const TAR_CODECS = zlibCodecs()

function validateEntry(entry: EntryData, paths: Set<string>): number {
  const { path, type } = entry
  if (type !== 'File' && type !== 'OldFile' && type !== 'Directory') {
    throw new Error(`Refusing non-regular entry in release archive: ${type}.`)
  }
  if (entry.mode !== undefined && (entry.mode & 0o6000) !== 0) {
    throw new Error('Refusing set-user-ID or set-group-ID entry in release archive.')
  }
  const name = type === 'Directory' ? path.replace(/\/$/u, '') : path
  if (
    path.includes('\\') ||
    path.includes('\0') ||
    /^[a-z]:/iu.test(path) ||
    name.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new Error(`Refusing unsafe release archive path: ${JSON.stringify(path.slice(0, 120))}.`)
  }
  if (paths.has(name)) {
    throw new Error(
      `Refusing duplicate release archive path: ${JSON.stringify(name.slice(0, 120))}.`
    )
  }
  paths.add(name)
  return Buffer.byteLength(name)
}

function inspectTar(): Transform {
  const parser = new Parser(TAR_OPTIONS)
  const paths = new Set<string>()
  let listingBytes = 0
  let bytes = 0
  let entryEnd = 0
  let remainder: Buffer = Buffer.alloc(0)
  let trailerBytes = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        bytes += chunk.length
        if (bytes > MAX_UNPACKED_BYTES) {
          throw new Error('Release archive exceeded the unpacked size limit.')
        }
        const input = remainder.length ? Buffer.concat([remainder, chunk]) : chunk
        const aligned = input.length - (input.length % TAR_BLOCK_BYTES)
        remainder = input.subarray(aligned)
        const start = bytes - input.length
        // The extractor sniffs these signatures before it parses the inspected tar.
        if (start === 0 && TAR_CODECS.some((codec) => codec.detect(input))) {
          throw new Error('Unexpected compression in release tar.')
        }
        if (!trailerBytes) {
          parser.push(input.subarray(0, aligned))
          for (let event = parser.next(); event; event = parser.next()) {
            if (event.type === 'entry') {
              if (parser.offset - entryEnd - TAR_BLOCK_BYTES > MAX_METADATA_BYTES) {
                throw new Error('Release archive exceeded the tar metadata limit.')
              }
              // Count the header as well as the path to bound the number of retained entries.
              listingBytes += TAR_BLOCK_BYTES + validateEntry(event.entry, paths)
              if (listingBytes > MAX_LISTING_BYTES) {
                throw new Error('Release archive exceeded the tar inspection limit.')
              }
            }
            if (event.type === 'entryEnd') {
              entryEnd = parser.position
            }
            if (event.type === 'end') {
              const trailerStart = parser.offset - TAR_BLOCK_BYTES
              if (trailerStart !== parser.position) {
                throw new Error('Release archive has tar metadata with no entry.')
              }
              const trailer = input.subarray(trailerStart - start, aligned)
              if (trailer.some((byte) => byte !== 0)) {
                throw new Error('Release archive has data after the last tar entry.')
              }
              trailerBytes = trailer.length
            }
          }
        } else {
          if (input.some((byte) => byte !== 0)) {
            throw new Error('Release archive has data after the last tar entry.')
          }
          trailerBytes += aligned
        }
        done(null, chunk)
      } catch (error) {
        done(error instanceof Error ? error : new Error(String(error)))
      }
    },
    flush(done) {
      if (trailerBytes < 2 * TAR_BLOCK_BYTES || remainder.length) {
        done(new Error('Release archive has a truncated tar body or trailer.'))
        return
      }
      done()
    }
  })
}

export async function extractVerifiedOrcadTar(
  archivePath: string,
  tarPath: string,
  extractDir: string,
  signal?: AbortSignal
): Promise<void> {
  const deadline = AbortSignal.timeout(TAR_TIMEOUT_MS)
  const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline
  lifetime.throwIfAborted()
  // Keep the inspected tar so extraction needs no second gzip pass.
  await pipeline(
    createReadStream(archivePath),
    createGunzip(),
    inspectTar(),
    createWriteStream(tarPath, { flags: 'wx', mode: 0o600 }),
    { signal: lifetime }
  )
  await fs.rm(archivePath)
  await extractInspectedTar(tarPath, extractDir, lifetime)
}

/** For an archive that is already unpacked to a plain tar. */
export async function inspectAndExtractTar(
  tarPath: string,
  extractDir: string,
  signal: AbortSignal
): Promise<void> {
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(TAR_TIMEOUT_MS)])
  await pipeline(
    createReadStream(tarPath),
    inspectTar(),
    new Writable({ write: (_chunk, _encoding, done) => done() }),
    { signal: lifetime }
  )
  await extractInspectedTar(tarPath, extractDir, lifetime)
}

async function extractInspectedTar(
  tarPath: string,
  extractDir: string,
  lifetime: AbortSignal
): Promise<void> {
  lifetime.throwIfAborted()
  const input = createReadStream(tarPath, { signal: lifetime })
  const closed = new Promise<void>((resolve) => input.once('close', resolve))
  try {
    await extract({
      ...TAR_OPTIONS,
      input,
      cwd: extractDir,
      preserveOwner: false,
      onEntry: () => lifetime.throwIfAborted(),
      fs: {
        ...fs,
        async open(path, flags, mode) {
          const handle = await fs.open(path, flags, mode)
          return {
            // The tar writer assumes each write consumes the entire chunk.
            write: (bytes) => writeAll(handle, bytes, lifetime),
            utimes: handle.utimes.bind(handle),
            chown: handle.chown.bind(handle),
            close: handle.close.bind(handle)
          }
        }
      }
    })
    lifetime.throwIfAborted()
  } finally {
    input.destroy()
    await closed
  }
  await fs.rm(tarPath)
}
