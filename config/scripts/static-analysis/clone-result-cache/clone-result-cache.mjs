import { execFileSync } from 'node:child_process'
import { hash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_AGE_DAYS = 7
// A renewed stamp rewrites the file, so renew only when an entry is well on its way to expiry.
const RENEW_DAYS = 2
const MAX_FILES = 4
const MAX_BYTES = 64 * 1024 * 1024

/** The clone's shared cache directory, or null when it must not be used. */
export function sharedCacheDirectory(root, name, disableVariable) {
  if (process.env.CI || process.env[disableVariable] === '0') {
    return null
  }
  const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
    cwd: root,
    encoding: 'utf8'
  }).trimEnd()
  if (path.basename(common) !== '.git') {
    return null
  }
  const directory = path.join(fs.realpathSync(path.resolve(root, common)), 'orca-cache', name)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  return fs.realpathSync(directory) === directory ? directory : null
}

function fileStamp(file) {
  const info = fs.statSync(file, { throwIfNoEntry: false })
  return info ? `${info.ino}:${info.size}:${info.mtimeMs}` : null
}

/** Entries by key as `[day, value]`; a missing, partial or corrupt file reads as empty. */
function readEntries(file) {
  try {
    if (fs.statSync(file).size > MAX_BYTES) {
      return new Map()
    }
    const text = fs.readFileSync(file, 'utf8')
    const body = text.slice(65)
    return hash('sha256', body) === text.slice(0, 64) ? new Map(JSON.parse(body)) : new Map()
  } catch {
    return new Map()
  }
}

function writeEntries(file, entries) {
  // Joining the checksum to a large Unicode string can create a second UTF-16 copy.
  const body = Buffer.from(JSON.stringify(entries))
  const header = Buffer.from(`${hash('sha256', body)}\n`)
  const staging = `${file}.${randomUUID()}`
  try {
    fs.writeFileSync(staging, Buffer.concat([header, body]), { flag: 'wx', mode: 0o600 })
    fs.renameSync(staging, file)
  } finally {
    fs.rmSync(staging, { force: true })
  }
}

// Other analysis versions' files, and staging files a killed run left behind.
function removeOldFiles(directory, current) {
  const others = fs
    .readdirSync(directory)
    .filter((name) => name !== current)
    .map((name) => path.join(directory, name))
    .map((file) => ({ file, at: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at)
  const surplus = others.filter(({ file }) => file.endsWith('.json')).slice(MAX_FILES - 1)
  const expired = others.filter(({ at }) => Date.now() - at > MAX_AGE_DAYS * DAY_MS)
  for (const { file } of [...surplus, ...expired]) {
    fs.rmSync(file, { force: true })
  }
}

/**
 * Results by key, shared by every worktree of the clone. Cache trouble only ever costs a recompute.
 * `signature` names the cache file: whatever, besides a key's own input, decides its result.
 */
export function openCloneResultCache(root, { name, disableVariable, signature, maxEntries }) {
  const today = Math.floor(Date.now() / DAY_MS)
  let file = null
  let loadedStamp = null
  let entries = new Map()
  try {
    const directory = sharedCacheDirectory(root, name, disableVariable)
    if (directory) {
      file = path.join(directory, `${signature()}.json`)
      loadedStamp = fileStamp(file)
      entries = readEntries(file)
    }
  } catch {
    file = null
  }
  const used = new Map()
  let dirty = false
  return {
    get(key) {
      const entry = entries.get(key)
      if (entry && !used.has(key)) {
        used.set(key, [today, entry[1]])
        dirty ||= today - entry[0] >= RENEW_DAYS
      }
      return (entry ?? used.get(key))?.[1]
    },
    set(key, value) {
      used.set(key, [today, value])
      dirty = true
    },
    save() {
      if (!file || !dirty) {
        return
      }
      try {
        // An edit or checkout mid-run may have loaded newer code than this file is named for.
        if (path.basename(file) !== `${signature()}.json`) {
          return
        }
        // Keep what other worktrees published meanwhile; losing a race only drops their newest entries.
        const others = fileStamp(file) === loadedStamp ? entries : readEntries(file)
        const merged = [...others].filter(
          ([key, [day]]) => !used.has(key) && today - day < MAX_AGE_DAYS
        )
        merged.sort(([, [a]], [, [b]]) => b - a)
        writeEntries(file, [...used, ...merged].slice(0, maxEntries))
        removeOldFiles(path.dirname(file), path.basename(file))
      } catch {
        // Another process may hold or have removed the file.
      }
    }
  }
}
