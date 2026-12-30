import { EventEmitter, on } from 'node:events'
import fs from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Worker } from 'node:worker_threads'
import { MAX_FILE_BYTES, readSourceFile } from './tree-snapshot-source.mjs'

const SNAPSHOT_VARIABLE = 'ORCA_RATCHET_TREE_SNAPSHOT'
// Checks repeatedly scan JS and TS. Read catalogs, docs and other occasional inputs on demand.
const SNAPSHOT_FILE = /\.[cm]?[jt]sx?$/
const BATCH_FILES = 128
const BUFFER_BYTES = 2 * MAX_FILE_BYTES
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }
// Below this count, Buffer.includes' native search beats a JS byte-by-byte automaton.
const AUTOMATON_MIN_NEEDLES = typeof Bun === 'undefined' ? 12 : 16
const MAX_AUTOMATON_STATES = 8192
const MATCH_STATE = 0xffff
const ENTRY_BATCH_SIZE = 64

function buildNeedleAutomaton(wanted) {
  const trie = [new Map()]
  const match = [0]
  for (const needle of wanted) {
    let state = 0
    for (const byte of needle) {
      let next = trie[state].get(byte)
      if (next === undefined) {
        next = trie.length
        if (next >= MAX_AUTOMATON_STATES) {
          return null
        }
        trie[state].set(byte, next)
        trie.push(new Map())
        match.push(0)
      }
      state = next
    }
    match[state] = 1
  }
  const transitions = new Uint16Array(trie.length * 256)
  const fail = new Uint16Array(trie.length)
  const queue = []
  for (const [byte, child] of trie[0]) {
    transitions[byte] = child
    queue.push(child)
  }
  for (let head = 0; head < queue.length; head++) {
    const state = queue[head]
    const row = state << 8
    const failRow = fail[state] << 8
    transitions.copyWithin(row, failRow, failRow + 256)
    for (const [byte, child] of trie[state]) {
      const fallback = transitions[failRow + byte]
      transitions[row + byte] = child
      fail[child] = fallback
      if (match[fallback]) {
        match[child] = 1
      }
      queue.push(child)
    }
  }
  for (let i = 0; i < transitions.length; i++) {
    if (match[transitions[i]]) {
      transitions[i] = MATCH_STATE
    }
  }
  return transitions
}

function createNeedleMatcher(needles) {
  if (!needles) {
    return () => true
  }
  const wanted = needles.map((needle) => Buffer.from(needle))
  if (wanted.length === 0) {
    return () => false
  }
  if (wanted.some((needle) => needle.length === 0)) {
    return () => true
  }
  const transitions = wanted.length >= AUTOMATON_MIN_NEEDLES ? buildNeedleAutomaton(wanted) : null
  if (!transitions) {
    return (bytes) => wanted.some((needle) => bytes.includes(needle))
  }
  return (bytes) => {
    let state = 0
    for (let i = 0; i < bytes.length; i++) {
      state = transitions[(state << 8) | bytes[i]]
      if (state === MATCH_STATE) {
        return true
      }
    }
    return false
  }
}

// One buffer per reader, plus a spare so the first reader to finish can start the next batch.
async function* readBatches(root, files) {
  const readers = []
  const channel = new EventEmitter()
  const batches = on(channel, 'batch')
  try {
    const count = Math.min(12, availableParallelism(), Math.ceil(files.length / BATCH_FILES))
    const send = (worker, first, end, buffer) => {
      worker.postMessage({ first, end, files: files.slice(first, end), buffer }, [buffer])
    }
    let next = 0
    const start = (worker, buffer) => {
      const end = Math.min(next + BATCH_FILES, files.length)
      send(worker, next, end, buffer)
      next = end
    }
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL('./tree-snapshot-reader.mjs', import.meta.url), {
        workerData: { root }
      })
      readers.push(worker)
      worker.on('message', (batch) => channel.emit('batch', worker, batch))
      worker.once('error', (error) => channel.emit('batch', worker, null, error))
      worker.once('exit', () => channel.emit('batch', worker, null))
      start(worker, new ArrayBuffer(BUFFER_BYTES))
    }
    const ready = new Map()
    let spare = new ArrayBuffer(BUFFER_BYTES)
    let first = 0
    while (first < files.length) {
      const [worker, result, error] = (await batches.next()).value
      if (!result) {
        throw error ?? new Error('A tree snapshot reader stopped early.')
      }
      const complete = result.first + result.sizes.length === result.end
      const ahead = complete && spare !== null && next < files.length
      if (ahead) {
        start(worker, spare)
        spare = null
      }
      ready.set(result.first, { worker, result, ahead })
      // Contents must be contiguous in tracked order even when readers finish out of order.
      while (ready.has(first)) {
        const item = ready.get(first)
        ready.delete(first)
        const { sizes, used, buffer, end } = item.result
        yield { first, sizes, bytes: Buffer.from(buffer, 0, used) }
        first += sizes.length
        if (item.ahead) {
          spare = buffer
        } else if (first < end) {
          send(item.worker, first, end, buffer)
        } else if (next < files.length) {
          start(item.worker, buffer)
        }
      }
    }
  } finally {
    await batches.return()
    await Promise.all(readers.map((worker) => worker.terminate()))
  }
}

async function writeContents(directory, root, files) {
  const paths = []
  const offsets = [0]
  let offset = 0
  const contents = await fs.promises.open(path.join(directory, 'contents'), 'w', 0o600)
  try {
    for await (const { first, sizes, bytes } of readBatches(root, files)) {
      await contents.writeFile(bytes)
      sizes.forEach((size, index) => {
        if (size >= 0) {
          paths.push(files[first + index])
          offset += size
          offsets.push(offset)
        }
      })
    }
  } finally {
    await contents.close()
  }
  return { paths, offsets }
}

/**
 * Copies the listed files into one temporary file, so checks that each scan the tree open one file instead of
 * tens of thousands. Returns the environment that makes `openTreeSnapshot` use it, and removes it when this process ends.
 */
export async function createTreeSnapshot(root, files) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'orca-tree-snapshot-'))
  const remove = () => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  const onSignal = (signal) => {
    remove()
    if (process.listenerCount(signal) > 0) {
      return
    }
    if (process.platform === 'win32') {
      process.exit(SIGNAL_EXIT_CODES[signal])
    }
    // process.exit() waits for workers stuck in native reads.
    process.kill(process.pid, signal)
  }
  process.once('exit', remove)
  for (const signal of Object.keys(SIGNAL_EXIT_CODES)) {
    process.once(signal, onSignal)
  }
  try {
    const index = await writeContents(
      directory,
      root,
      files.filter((file) => SNAPSHOT_FILE.test(file))
    )
    await fs.promises.writeFile(
      path.join(directory, 'index.json'),
      JSON.stringify({ root: fs.realpathSync(root), ...index }),
      { mode: 0o600 }
    )
    return { [SNAPSHOT_VARIABLE]: directory }
  } catch (error) {
    // Free space before the runner falls back to direct reads.
    for (const signal of Object.keys(SIGNAL_EXIT_CODES)) {
      process.off(signal, onSignal)
    }
    remove()
    process.off('exit', remove)
    throw error
  }
}

/** The runner's snapshot of `root`, or null when there is none. */
export function openTreeSnapshot(root, { readMissing = readSourceFile } = {}) {
  const directory = process.env[SNAPSHOT_VARIABLE]
  if (!directory) {
    return null
  }
  const index = JSON.parse(fs.readFileSync(path.join(directory, 'index.json'), 'utf8'))
  if (index.root !== fs.realpathSync(root)) {
    return null
  }
  // Adjacent offsets bound each file without allocating a tuple per path in every reader.
  const { paths, offsets } = index
  if (
    !Array.isArray(paths) ||
    !Array.isArray(offsets) ||
    offsets.length !== paths.length + 1 ||
    offsets[0] !== 0
  ) {
    throw new Error('Invalid source snapshot index')
  }
  const locations = new Map()
  for (let i = 0; i < paths.length; i++) {
    const end = offsets[i + 1]
    const size = end - offsets[i]
    if (!Number.isSafeInteger(end) || size < 0 || size > MAX_FILE_BYTES) {
      throw new Error('Invalid source snapshot entry')
    }
    locations.set(paths[i], i)
  }
  const openReader = () => {
    // Only strings leave this reader, so the next window can overwrite the same buffer.
    const buffer = Buffer.allocUnsafe(MAX_FILE_BYTES)
    const fd = fs.openSync(path.join(directory, 'contents'), 'r')
    let windowStart = 0
    let windowEnd = 0
    const load = (i) => {
      const start = offsets[i]
      const end = offsets[i + 1]
      if (start < windowStart || end > windowEnd) {
        windowStart = start
        windowEnd = start
        while (windowEnd < end) {
          const used = windowEnd - start
          const count = fs.readSync(fd, buffer, used, buffer.length - used, windowEnd)
          if (count === 0) {
            throw new Error('Incomplete source snapshot')
          }
          windowEnd += count
        }
      }
      return buffer.subarray(start - windowStart, end - windowStart)
    }
    const readFile = (file) => {
      const location = locations.get(file)
      return location === undefined ? readMissing(path.join(root, file)) : load(location)
    }
    return { readFile, close: () => fs.closeSync(fd) }
  }
  const snapshot = {
    has: (file) => locations.has(file),
    // Plain loop avoids V8's generator-frame penalty around the byte matcher.
    read(files, needles) {
      const matches = createNeedleMatcher(needles)
      const result = new Map()
      const reader = openReader()
      try {
        for (const file of files) {
          const bytes = reader.readFile(file)
          if (bytes && matches(bytes)) {
            result.set(file, bytes.toString('utf8'))
          }
        }
      } finally {
        reader.close()
      }
      return result
    },
    /** Each file's text in the order given, limited to files containing one of `needles` when passed. */
    *entries(files, needles) {
      const matches = createNeedleMatcher(needles)
      const reader = openReader()
      const iterator = files[Symbol.iterator]()
      const batch = []
      const fill = () => {
        batch.length = 0
        while (batch.length < ENTRY_BATCH_SIZE) {
          const step = iterator.next()
          if (step.done) {
            return false
          }
          const bytes = reader.readFile(step.value)
          if (bytes && matches(bytes)) {
            batch.push([step.value, bytes.toString('utf8')])
          }
        }
        return true
      }
      let more = true
      try {
        while (more) {
          more = fill()
          for (let i = 0; i < batch.length; i++) {
            yield batch[i]
          }
        }
      } finally {
        if (more) {
          iterator.return?.()
        }
        reader.close()
      }
    }
  }
  return snapshot
}
