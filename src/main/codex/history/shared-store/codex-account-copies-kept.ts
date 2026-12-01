import {
  appendFileSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

/** What later launches may skip or go straight to, by home-relative name; only ever a hint. */
const KEPT_COPIES_FILE = '.orca-history-copies-kept.json'
// Far past any real record (400k notes are ~150 MiB): a larger file is ignored, never read whole.
const MAX_NOTES_BYTES = 256 * 1024 * 1024
// Differing copies found since the record was last written, a `[name, keptKey]` line each:
// appending costs only the new notes, and the next write of the record takes them in.
const ADDED_FILE = '.orca-history-copies-kept.added.jsonl'
// Kept apart from the differing notes: changing one name never rewrites them.
const OVERSIZED_FILE = '.orca-history-copies-oversized.json'

/** Name to `keptKey` as last compared. */
export type KeptCopies = Record<string, string>

/**
 * `differs`: copies with bytes ~/.codex lacks, compared again once a key changes. `oversized`:
 * copies larger than a launch's budget, so an oversized turn needn't walk the home to find one.
 */
export type KeptRecord = { differs: KeptCopies; oversized: string[] }

export const keptKey = (copyKey: string, original: string, originalKey: string): string =>
  `${copyKey}|${original}|${originalKey}`

export function readKeptCopies(accountHome: string): KeptRecord {
  const recordPath = join(accountHome, KEPT_COPIES_FILE)
  const addedPath = join(accountHome, ADDED_FILE)
  const oversizedPath = join(accountHome, OVERSIZED_FILE)
  // Combined limit across record and additions: two large files together would exhaust the worker heap.
  const notesTooLarge = sizeOf(recordPath) + sizeOf(addedPath) > MAX_NOTES_BYTES
  if (notesTooLarge) {
    rmSync(recordPath, { force: true })
    rmSync(addedPath, { force: true })
  }
  const record = notesTooLarge ? { differs: {}, oversized: [] } : readRecord(recordPath)
  try {
    const names: unknown = JSON.parse(readNotes(oversizedPath))
    record.oversized = Array.isArray(names)
      ? names.filter((name): name is string => typeof name === 'string')
      : []
  } catch {
    // Missing (or from before this file): what the record held, else found again by a walk.
  }
  if (!notesTooLarge) {
    try {
      const raw = readNotes(addedPath)
      for (let start = 0; start < raw.length;) {
        const end = raw.indexOf('\n', start)
        const line = end === -1 ? raw.slice(start) : raw.slice(start, end)
        start = end === -1 ? raw.length : end + 1
        if (!line) {
          continue
        }
        try {
          const entry: unknown = JSON.parse(line)
          if (
            Array.isArray(entry) &&
            typeof entry[0] === 'string' &&
            typeof entry[1] === 'string'
          ) {
            record.differs[entry[0]] = entry[1]
          }
        } catch {
          // A torn last line: that copy is compared again.
        }
      }
    } catch {
      // Nothing added.
    }
  }
  return record
}

/** Notes newly differing copies at the cost of only their own lines. */
export function addKeptCopies(accountHome: string, noted: KeptCopies): void {
  const lines = Object.entries(noted).map((entry) => `${JSON.stringify(entry)}\n`)
  if (lines.length > 0) {
    try {
      // From a fresh line: a torn earlier append can't swallow the first of these.
      appendFileSync(join(accountHome, ADDED_FILE), `\n${lines.join('')}`)
    } catch {
      // Only a hint: those copies are compared again.
    }
  }
}

/**
 * Takes the added notes into the record once they are as large as it, so the bytes rewritten over
 * all launches stay proportional to the notes ever added.
 */
export function foldKeptCopies(accountHome: string): void {
  const recordPath = join(accountHome, KEPT_COPIES_FILE)
  const addedPath = join(accountHome, ADDED_FILE)
  const record = sizeOf(recordPath)
  const added = sizeOf(addedPath)
  if (record + added > MAX_NOTES_BYTES) {
    rmSync(recordPath, { force: true })
    rmSync(addedPath, { force: true })
    return
  }
  if (added > 0 && added >= record) {
    writeKeptCopies(accountHome, readKeptCopies(accountHome))
  }
}

// Only a hint: one too large to be real is removed unread, so later notes start afresh.
function readNotes(path: string): string {
  if (sizeOf(path) > MAX_NOTES_BYTES) {
    rmSync(path, { force: true })
    return ''
  }
  return readFileSync(path, 'utf8')
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

function readRecord(recordPath: string): KeptRecord {
  try {
    const parsed: unknown = JSON.parse(readNotes(recordPath))
    if (parsed && typeof parsed === 'object') {
      const differs = 'differs' in parsed ? parsed.differs : null
      const oversized = 'oversized' in parsed ? parsed.oversized : null
      return {
        differs:
          differs && typeof differs === 'object'
            ? Object.fromEntries(
                Object.entries(differs).filter((entry): entry is [string, string] => {
                  return typeof entry[1] === 'string'
                })
              )
            : {},
        oversized: Array.isArray(oversized)
          ? oversized.filter((name): name is string => typeof name === 'string')
          : []
      }
    }
  } catch {
    // Missing or torn: those copies are compared again.
  }
  return { differs: {}, oversized: [] }
}

/** Writes the differing notes (folding in the added ones); oversized names have their own file. */
export function writeKeptCopies(accountHome: string, record: KeptRecord): void {
  if (
    replaceKeptFile(join(accountHome, KEPT_COPIES_FILE), { version: 2, differs: record.differs })
  ) {
    // The record just written was read with the added notes in it.
    rmSync(join(accountHome, ADDED_FILE), { force: true })
  }
}

export function writeOversizedCopies(accountHome: string, names: string[]): void {
  replaceKeptFile(join(accountHome, OVERSIZED_FILE), names)
}

// Only ever a hint: every copy it names is checked in full before anything is done to it.
function replaceKeptFile(target: string, value: unknown): boolean {
  const staged = `${target}.${process.pid}.tmp`
  try {
    writeFileSync(staged, `${JSON.stringify(value)}\n`)
    renameSync(staged, target)
    return true
  } catch {
    try {
      unlinkSync(staged)
    } catch {
      // Nothing staged.
    }
    return false
  }
}
