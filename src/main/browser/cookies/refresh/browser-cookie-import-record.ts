import { app } from 'electron'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { forgetAgentCookieApprovalsForPartition } from '../agent-approval/browser-cookie-agent-approval-store'
import {
  mergeCookieImportRecord,
  type CookieFingerprint,
  type CookieImportRecord
} from './cookie-import-record-model'
import { isPlainRecord } from '#shared/validation/plain-record'

/** Keyed by the jar's partition: a profile's own, an SSH host's or a paired server's route jar. */
const FILE_NAME = 'browser-cookie-import-records.json'
const FORMAT_VERSION = 1

type StoredRecords = Map<string, CookieImportRecord>
let loaded: Promise<StoredRecords | null> | null = null
let changes: Promise<unknown> = Promise.resolve()
// Memory is ahead of the file, so the next change writes even when it changes nothing itself.
let unsaved = false
let unreadable = false
const partitionGeneration = new Map<string, number>()

function storePath(): string | null {
  try {
    return join(app.getPath('userData'), FILE_NAME)
  } catch {
    return null
  }
}

const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number'

const isFingerprint = (v: unknown): v is CookieFingerprint =>
  isPlainRecord(v) &&
  [v.n, v.d, v.p, v.h].every(isStr) &&
  (v.e === undefined || isNum(v.e)) &&
  (v.ho === undefined || v.ho === 1)

function isImportRecord(v: unknown): v is CookieImportRecord {
  if (!isPlainRecord(v) || !isPlainRecord(v.source) || !isPlainRecord(v.sites)) {
    return false
  }
  const s = v.source
  return (
    [s.browserFamily, s.profileDirectory, s.profileName].every(isStr) &&
    (v.fullImportAt === null || isNum(v.fullImportAt)) &&
    (v.lastRefreshedAt === undefined || isNum(v.lastRefreshedAt)) &&
    Object.values(v.sites).every(
      (site) =>
        isPlainRecord(site) &&
        isNum(site.importedAt) &&
        Array.isArray(site.cookies) &&
        site.cookies.every(isFingerprint)
    )
  )
}

function parseRecords(raw: string): StoredRecords | null {
  const parsed: unknown = JSON.parse(raw)
  if (!isPlainRecord(parsed) || parsed.version !== FORMAT_VERSION) {
    return null
  }
  const records: StoredRecords = new Map()
  for (const [p, r] of isPlainRecord(parsed.partitions) ? Object.entries(parsed.partitions) : []) {
    if (isImportRecord(r)) {
      records.set(p, r)
    }
  }
  return records
}

function load(): Promise<StoredRecords | null> {
  if (loaded) {
    return loaded
  }
  const path = storePath()
  if (!path) {
    return Promise.resolve(null)
  }
  const pending = readFile(path, 'utf-8').then(
    (raw) => {
      unreadable = false
      try {
        return parseRecords(raw) ?? new Map()
      } catch {
        return new Map()
      }
    },
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        return new Map()
      }
      if (loaded === pending) {
        loaded = null
      }
      if (!unreadable) {
        console.warn('[browser-cookies] Failed to read import records:', err)
      }
      unreadable = true
      return null
    }
  )
  loaded = pending
  return pending
}

function change(apply: (records: StoredRecords) => StoredRecords | null): Promise<void> {
  const run = changes.then(async () => {
    const current = await load()
    const path = storePath()
    const next = current && path ? (apply(current) ?? (unsaved ? current : null)) : null
    if (!next || !path) {
      return
    }
    const tmp = `${path}.${process.pid}.tmp`
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(
        tmp,
        JSON.stringify({ version: FORMAT_VERSION, partitions: Object.fromEntries(next) }),
        { mode: 0o600 }
      )
      await renameFileWithWindowsRetryAsync(tmp, path)
      unsaved = false
    } catch (error) {
      if (!unsaved) {
        console.warn('[browser-cookies] Failed to save import records:', error)
      }
      unsaved = true
      await unlink(tmp).catch(() => {})
    }
    // Even unsaved: a cleared jar must not offer Refresh.
    loaded = Promise.resolve(next)
  })
  changes = run.catch(() => {})
  return run
}

export const readCookieImportPartitionGeneration = (partition: string): number =>
  partitionGeneration.get(partition) ?? 0

export const readCookieImportRecord = async (
  partition: string
): Promise<CookieImportRecord | null> => (await load())?.get(partition) ?? null

export const recordCookieImport = (
  partition: string,
  next: Parameters<typeof mergeCookieImportRecord>[1] & {
    expectedGeneration?: number
    requireMatchingSource?: boolean
  }
): Promise<void> =>
  change((records) => {
    if (
      next.expectedGeneration !== undefined &&
      readCookieImportPartitionGeneration(partition) !== next.expectedGeneration
    ) {
      return null
    }
    const existing = records.get(partition) ?? null
    const sourceMismatch =
      next.requireMatchingSource &&
      (!existing ||
        existing.source.browserFamily !== next.source.browserFamily ||
        existing.source.profileDirectory !== next.source.profileDirectory)
    return sourceMismatch
      ? null
      : new Map(records).set(partition, mergeCookieImportRecord(existing, next))
  })

export function forgetCookieImportRecord(partition: string): Promise<void> {
  partitionGeneration.set(partition, readCookieImportPartitionGeneration(partition) + 1)
  forgetAgentCookieApprovalsForPartition(partition)
  return change((records) => {
    if (!records.has(partition)) {
      return null
    }
    const next = new Map(records)
    next.delete(partition)
    return next
  })
}
