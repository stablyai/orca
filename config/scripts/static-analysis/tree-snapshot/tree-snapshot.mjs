import fs from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Worker } from 'node:worker_threads'

const SNAPSHOT_VARIABLE = 'ORCA_RATCHET_TREE_SNAPSHOT'
// Checks repeatedly scan JS and TS. Read catalogs, docs and other occasional inputs on demand.
const SNAPSHOT_FILE = /\.[cm]?[jt]sx?$/
const MAX_FILE_BYTES = 4 * 1024 * 1024
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }

/** Reads on several threads: opening a file is mostly waiting. */
async function readBatches(root, files) {
  const nextFile = new Int32Array(new SharedArrayBuffer(4))
  const readers = Array.from(
    { length: Math.min(12, availableParallelism()) },
    () =>
      new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./tree-snapshot-reader.mjs', import.meta.url), {
          workerData: { root, files, nextFile, maxFileBytes: MAX_FILE_BYTES }
        })
        worker.once('message', resolve)
        worker.once('error', reject)
        worker.once('exit', () => reject(new Error('A tree snapshot reader stopped early.')))
      })
  )
  return (await Promise.all(readers)).flat().sort((left, right) => left.first - right.first)
}

/**
 * Copies the listed files into one temporary file, so checks that each scan the tree open one file instead of
 * tens of thousands. Returns the environment that makes `openTreeSnapshot` use it, and removes it when this process ends.
 */
export async function createTreeSnapshot(root, files) {
  const wanted = files.filter((file) => SNAPSHOT_FILE.test(file))
  const batches = await readBatches(root, wanted)
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'orca-tree-snapshot-'))
  const remove = () => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  process.once('exit', remove)
  for (const [signal, code] of Object.entries(SIGNAL_EXIT_CODES)) {
    process.once(signal, () => process.exit(code))
  }
  const entries = []
  let offset = 0
  const contents = fs.openSync(path.join(directory, 'contents'), 'w', 0o600)
  try {
    for (const { first, sizes, bytes } of batches) {
      fs.writeFileSync(contents, bytes)
      sizes.forEach((size, index) => {
        if (size >= 0) {
          entries.push([wanted[first + index], offset, size])
          offset += size
        }
      })
    }
  } finally {
    fs.closeSync(contents)
  }
  fs.writeFileSync(
    path.join(directory, 'index.json'),
    JSON.stringify({ root: fs.realpathSync(root), entries }),
    { mode: 0o600 }
  )
  return { [SNAPSHOT_VARIABLE]: directory }
}

function readFileOrNull(file) {
  try {
    return fs.readFileSync(file)
  } catch {
    return null
  }
}

/** The runner's snapshot of `root`, or null when there is none. */
export function openTreeSnapshot(root, { readMissing = readFileOrNull } = {}) {
  const directory = process.env[SNAPSHOT_VARIABLE]
  if (!directory) {
    return null
  }
  const index = JSON.parse(fs.readFileSync(path.join(directory, 'index.json'), 'utf8'))
  if (index.root !== fs.realpathSync(root)) {
    return null
  }
  const locations = new Map()
  for (const entry of index.entries) {
    const [file, start, size] = entry
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(size) ||
      start < 0 ||
      size < 0 ||
      size > MAX_FILE_BYTES
    ) {
      throw new Error('Invalid source snapshot entry')
    }
    locations.set(file, entry)
  }
  const snapshot = {
    has: (file) => locations.has(file),
    read(files, needles) {
      return new Map(snapshot.entries(files, needles))
    },
    /** Each file's text in the order given, limited to files containing one of `needles` when passed. */
    *entries(files, needles) {
      const wanted = needles?.map((needle) => Buffer.from(needle))
      const matches = (bytes) => !wanted || wanted.some((needle) => bytes.includes(needle))
      // Only strings leave this iterator, so the next window can overwrite the same buffer.
      const buffer = Buffer.allocUnsafe(MAX_FILE_BYTES)
      const fd = fs.openSync(path.join(directory, 'contents'), 'r')
      let windowStart = 0
      let windowEnd = 0
      const load = ([, start, size]) => {
        if (start < windowStart || start + size > windowEnd) {
          windowStart = start
          windowEnd = start
          while (windowEnd < start + size) {
            const used = windowEnd - start
            const count = fs.readSync(fd, buffer, used, buffer.length - used, windowEnd)
            if (count === 0) {
              throw new Error('Incomplete source snapshot')
            }
            windowEnd += count
          }
        }
        return buffer.subarray(start - windowStart, start - windowStart + size)
      }
      try {
        for (const file of files) {
          const location = locations.get(file)
          const bytes = location ? load(location) : readMissing(path.join(root, file))
          if (bytes && matches(bytes)) {
            yield [file, bytes.toString('utf8')]
          }
        }
      } finally {
        fs.closeSync(fd)
      }
    }
  }
  return snapshot
}
