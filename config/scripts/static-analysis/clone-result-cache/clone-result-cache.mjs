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
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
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
function readEntries(file, maxBytes) {
  try {
    if (fs.statSync(file).size > maxBytes) {
      return new Map()
    }
    const text = fs.readFileSync(file, 'utf8')
    const body = text.slice(65)
    return hash('sha256', body) === text.slice(0, 64) ? new Map(JSON.parse(body)) : new Map()
  } catch {
    return new Map()
  }
}

function encodeEntries(entries, maxEntries, maxBytes) {
  // Joining the checksum to a large Unicode string can create a second UTF-16 copy.
  const body = Buffer.from(JSON.stringify(entries.slice(0, maxEntries)))
  if (body.length <= maxBytes) {
    return body
  }
  // Current entries come first. Skip oversized values without losing smaller ones that follow.
  const kept = []
  let bytes = 2
  for (const entry of entries) {
    const text = JSON.stringify(entry)
    const next = bytes + (kept.length ? 1 : 0) + Buffer.byteLength(text)
    if (next <= maxBytes) {
      kept.push(text)
      bytes = next
      if (kept.length === maxEntries) {
        break
      }
    }
  }
  return Buffer.from(`[${kept.join(',')}]`)
}

function writeEntries(file, entries, maxEntries, maxBytes) {
  const body = encodeEntries(entries, maxEntries, maxBytes - 65)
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
function removeOldFiles(directory, names, current, prefix) {
  const others = names
    .filter((name) => name !== current && name.startsWith(prefix))
    .map((name) => path.join(directory, name))
    .map((file) => ({ file, at: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at)
  const available = names.includes(current) ? MAX_FILES - 1 : MAX_FILES
  const surplus = others.filter(({ file }) => file.endsWith('.json')).slice(available)
  const expired = others.filter(({ at }) => Date.now() - at > MAX_AGE_DAYS * DAY_MS)
  for (const { file } of [...surplus, ...expired]) {
    try {
      fs.rmSync(file, { force: true })
    } catch {
      // A file in use on Windows must not block cleanup elsewhere.
    }
  }
}

function openCacheFile(file, maxEntries, maxBytes) {
  const today = Math.floor(Date.now() / DAY_MS)
  let loadedStamp = null
  let entries = new Map()
  if (file) {
    try {
      loadedStamp = fileStamp(file)
      if (loadedStamp) {
        entries = readEntries(file, maxBytes)
      }
    } catch {
      file = null
    }
  }
  const used = new Map()
  let dirty = false
  return {
    get(key) {
      const entry = entries.get(key)
      if (entry && !used.has(key)) {
        used.set(key, entry[0] === today ? entry : [today, entry[1]])
        dirty ||= today - entry[0] >= RENEW_DAYS
      }
      return (entry ?? used.get(key))?.[1]
    },
    set(key, value) {
      used.set(key, [today, value])
      dirty = true
    },
    get dirty() {
      return dirty
    },
    save() {
      if (!file) {
        return 'failed'
      }
      try {
        // A save to another shard must still expire unused entries in this one.
        if (
          !dirty &&
          (used.size === entries.size ||
            !entries.values().some(([day]) => today - day >= MAX_AGE_DAYS))
        ) {
          return 'unchanged'
        }
        // Keep what other worktrees published meanwhile; losing a race only drops their newest entries.
        const others = fileStamp(file) === loadedStamp ? entries : readEntries(file, maxBytes)
        const merged = [...others].filter(
          ([key, [day]]) => !used.has(key) && today - day < MAX_AGE_DAYS
        )
        merged.sort(([, [a]], [, [b]]) => b - a)
        writeEntries(file, [...used, ...merged], maxEntries, maxBytes)
        return 'written'
      } catch {
        // Another process may hold or have removed the file.
        return 'failed'
      }
    }
  }
}

/**
 * Results by key, shared by every worktree of the clone. Cache trouble only ever costs a recompute.
 * For large caches, shard by the first character of a base64url digest so one edit rewrites only one file.
 */
export function openCloneResultCache(
  root,
  { name, disableVariable, signature, maxEntries, shardByBase64Prefix }
) {
  let directory
  let version
  try {
    directory = sharedCacheDirectory(
      root,
      shardByBase64Prefix ? `${name}-shards` : name,
      disableVariable
    )
    if (directory) {
      version = signature()
    }
  } catch {
    directory = null
  }
  if (!directory) {
    return openCacheFile(null, maxEntries, MAX_BYTES)
  }
  // Numeric filenames keep upper and lowercase prefixes distinct on case-insensitive disks.
  const prefixes = shardByBase64Prefix ? Array.from(BASE64URL, (_, index) => `${index}-`) : ['']
  const count = prefixes.length
  const parts = prefixes.map((prefix) => {
    const file = path.join(directory, `${prefix}${version}.json`)
    return openCacheFile(file, Math.ceil(maxEntries / count), MAX_BYTES / count)
  })
  const part = (key) => parts[BASE64URL.indexOf(key[0])]
  return {
    get: shardByBase64Prefix ? (key) => part(key).get(key) : parts[0].get,
    set: shardByBase64Prefix ? (key, value) => part(key).set(key, value) : parts[0].set,
    save() {
      if (!parts.some((item) => item.dirty)) {
        return
      }
      try {
        // A checkout mid-run may have loaded newer analysis code.
        if (version !== signature()) {
          return
        }
        const results = parts.map((item) => item.save())
        if (!results.includes('written')) {
          return
        }
        // Sweep inactive prefixes too, with one directory listing per save.
        const names = fs.readdirSync(directory)
        for (const [index, prefix] of prefixes.entries()) {
          if (results[index] !== 'failed') {
            removeOldFiles(directory, names, `${prefix}${version}.json`, prefix)
          }
        }
      } catch {
        // Analysis code or cache files may have disappeared during a checkout.
      }
    }
  }
}
