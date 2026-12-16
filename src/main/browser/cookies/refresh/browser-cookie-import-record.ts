import { randomUUID } from 'node:crypto'
import {
  dismissHostCookieNotices,
  dismissRouteCookieNotices
} from '../client-route/browser-route-cookie-notices'
import { app } from 'electron'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { forgetAgentCookieApprovalsForPartition } from '../agent-approval/browser-cookie-agent-approval-store'
import {
  mergeCookieImportRecord,
  type CookieFingerprint,
  type CookieImportRecord
} from './cookie-import-record-model'

/** Keyed by the jar's partition: a profile's own, an SSH host's or a paired server's route jar. */
const FILE_NAME = 'browser-cookie-import-records.json'
const FORMAT_VERSION = 1

type StoredRecords = Map<string, CookieImportRecord>
let loaded: Promise<StoredRecords | null> | null = null
let changes: Promise<unknown> = Promise.resolve()
// A failed delete must still revoke the old revision. Retry it on the next durable change.
const revoked = new Set<string>()
const partitionGeneration = new Map<string, number>()
const targetEpochs = new Map<string, number>()
const activeFullClears = new Map<string, number>()
const lastClearGeneration = new Map<string, number>()
const activePartitionClears = new Map<string, number>()

export const sshHostCookieTargetKey = (sshTargetId: string): string => `ssh-host:${sshTargetId}`
export const sshCookieTargetKey = (sshTargetId: string, profileId: string): string =>
  `ssh:${sshTargetId}:${profileId}`
export const clientHostCookieTargetKey = (environmentId: string): string =>
  `client-host:${environmentId}`
export const clientCookieTargetKey = (environmentId: string, profileId: string): string =>
  `client:${environmentId}:${profileId}`

export const readCookieTargetEpoch = (targetKey: string): number => targetEpochs.get(targetKey) ?? 0

export function bumpCookieTargetEpoch(targetKey: string): number {
  const next = readCookieTargetEpoch(targetKey) + 1
  targetEpochs.set(targetKey, next)
  dismissHostCookieNotices(targetKey)
  return next
}

export function isCookiePartitionClearing(partition: string): boolean {
  return (activePartitionClears.get(partition) ?? 0) > 0
}

/** Reserves a partition clear: invalidates concurrent imports/restores until durable wipe and metadata commit finish. */
export function beginCookiePartitionClear(
  partition: string,
  scope: 'all' | 'google' = 'all'
): () => void {
  activePartitionClears.set(partition, (activePartitionClears.get(partition) ?? 0) + 1)
  invalidateCookieImportPartitionGeneration(partition)
  if (scope === 'all') {
    activeFullClears.set(partition, (activeFullClears.get(partition) ?? 0) + 1)
    lastClearGeneration.set(partition, readCookieImportPartitionGeneration(partition))
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (activePartitionClears.get(partition) ?? 1) - 1
    if (remaining <= 0) {
      activePartitionClears.delete(partition)
      invalidateCookieImportPartitionGeneration(partition)
    } else {
      activePartitionClears.set(partition, remaining)
    }
    if (scope === 'all') {
      const full = (activeFullClears.get(partition) ?? 1) - 1
      if (full === 0) {
        activeFullClears.delete(partition)
      } else {
        activeFullClears.set(partition, full)
      }
      lastClearGeneration.set(partition, readCookieImportPartitionGeneration(partition))
    }
  }
}

export function wasCookiePartitionClearedSince(partition: string, generation: number): boolean {
  return activeFullClears.has(partition) || (lastClearGeneration.get(partition) ?? 0) > generation
}

function storePath(): string | null {
  try {
    return join(app.getPath('userData'), FILE_NAME)
  } catch {
    return null
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number'

const isFingerprint = (v: unknown): v is CookieFingerprint =>
  isObj(v) &&
  [v.n, v.d, v.p, v.h].every(isStr) &&
  (v.k === undefined ||
    v.k === null ||
    (Array.isArray(v.k) && v.k.length === 2 && isStr(v.k[0]) && typeof v.k[1] === 'boolean')) &&
  (v.e === undefined || isNum(v.e)) &&
  (v.ho === undefined || v.ho === 1)

function isImportRecord(v: unknown): v is CookieImportRecord {
  if (!isObj(v) || !isObj(v.source) || !isObj(v.sites)) {
    return false
  }
  const s = v.source
  return (
    [s.browserFamily, s.profileDirectory, s.profileName].every(isStr) &&
    (v.fullImportAt === null || isNum(v.fullImportAt)) &&
    (v.lastRefreshedAt === undefined || isNum(v.lastRefreshedAt)) &&
    Object.values(v.sites).every(
      (site) =>
        isObj(site) &&
        isNum(site.importedAt) &&
        Array.isArray(site.cookies) &&
        site.cookies.every(isFingerprint)
    )
  )
}

function parseRecords(raw: string): StoredRecords | null {
  const parsed: unknown = JSON.parse(raw)
  if (!isObj(parsed) || parsed.version !== FORMAT_VERSION) {
    return null
  }
  const records: StoredRecords = new Map()
  for (const [p, r] of isObj(parsed.partitions) ? Object.entries(parsed.partitions) : []) {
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
      return null
    }
  )
  loaded = pending
  return pending
}

function change(
  apply: (records: StoredRecords) => StoredRecords | null,
  revokePartition?: string,
  expectedRecord?: CookieImportRecord
): Promise<StoredRecords | null> {
  const run = changes.then(async () => {
    const loading = load()
    if (revokePartition !== undefined) {
      if (expectedRecord && (await loading)?.get(revokePartition) !== expectedRecord) {
        return null
      }
      revoked.add(revokePartition)
    }
    const current = await loading
    const path = storePath()
    if (!current || !path) {
      if (revokePartition !== undefined) {
        throw new Error('browser_cookie_import_record_unavailable')
      }
      return null
    }
    if (revokePartition !== undefined && !current.has(revokePartition)) {
      revoked.delete(revokePartition)
      return null
    }
    const records = new Map(current)
    for (const partition of revoked) {
      records.delete(partition)
    }
    const next = apply(records)
    if (!next) {
      return null
    }
    const tmp = `${path}.${process.pid}.tmp`
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(
        tmp,
        JSON.stringify({ version: FORMAT_VERSION, partitions: Object.fromEntries(next) }),
        { mode: 0o600 }
      )
      if (!(await renameFileWithWindowsRetryAsync(tmp, path))) {
        throw new Error('browser_cookie_import_record_unavailable')
      }
      revoked.clear()
      loaded = Promise.resolve(next)
      return next
    } catch (error) {
      await unlink(tmp).catch(() => {})
      if (revokePartition !== undefined) {
        throw error
      }
      return null
    }
  })
  changes = run.catch(() => {})
  return run
}

export const readCookieImportPartitionGeneration = (partition: string): number =>
  partitionGeneration.get(partition) ?? 0

export function snapshotCookieImportPartitionGenerations(): (partition: string) => number {
  const generations = new Map(partitionGeneration)
  return (partition) => generations.get(partition) ?? 0
}

// Record identity changes on every replacement, even two imports within one millisecond.
const recordRevisions = new WeakMap<CookieImportRecord, string>()

export function cookieImportRecordRevision(record: CookieImportRecord): string {
  const revision = recordRevisions.get(record) ?? randomUUID()
  recordRevisions.set(record, revision)
  return revision
}

export async function readCookieImportRecord(
  partition: string
): Promise<CookieImportRecord | null> {
  const records = await load()
  return revoked.has(partition) ? null : (records?.get(partition) ?? null)
}

export async function recordCookieImport(
  partition: string,
  next: Parameters<typeof mergeCookieImportRecord>[1] & {
    expectedGeneration?: number
    expectedRecord?: CookieImportRecord | null
    isAuthorized?: () => boolean
  }
): Promise<CookieImportRecord | null> {
  const published = await change((records) => {
    if (
      next.expectedGeneration !== undefined &&
      readCookieImportPartitionGeneration(partition) !== next.expectedGeneration
    ) {
      return null
    }
    if (next.isAuthorized && !next.isAuthorized()) {
      return null
    }
    const existing = records.get(partition) ?? null
    if (next.expectedRecord !== undefined && existing !== next.expectedRecord) {
      return null
    }
    return records.set(partition, mergeCookieImportRecord(existing, next))
  })
  return published?.get(partition) ?? null
}

export function invalidateCookieImportPartitionGeneration(partition: string): void {
  partitionGeneration.set(partition, readCookieImportPartitionGeneration(partition) + 1)
  dismissRouteCookieNotices(partition)
  forgetAgentCookieApprovalsForPartition(partition)
}

export async function deleteCookieImportRecord(
  partition: string,
  expectedRecord?: CookieImportRecord
): Promise<void> {
  await change((records) => records, partition, expectedRecord)
}

export function forgetCookieImportRecord(partition: string): Promise<void> {
  invalidateCookieImportPartitionGeneration(partition)
  return deleteCookieImportRecord(partition)
}
