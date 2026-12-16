// Manifest persistence and digest verification for Orca-managed bot skill copies.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { createSettledFileCache, type RecordedSkillTreeStat } from './bot-skill-copy-stat-cache'
import { compareCodeUnits, digestSkillTree } from './bot-skill-copy-tree'

const COPIES_MANIFEST_DIR = '.orca'
const COPIES_MANIFEST_FILE = 'bot-skill-copies.json'
const COPIES_MANIFEST_VERSION = 1
const SHA256_HEX = /^[a-f0-9]{64}$/u
const manifestCache = createSettledFileCache<ReadonlyMap<string, ManagedSkillCopyEntry>>()

export type ManagedSkillCopyBackupCleanup =
  | { name: string; status: 'retiring' }
  | { name: string; status: 'unverified'; digest: string }

/** Recorded pristine digest(s), restore-blocking backup, non-blocking cleanups, and stat fingerprints. */
export type ManagedSkillCopyEntry = {
  digest: string
  previousDigest?: string
  pendingBackup?: string
  cleanupBackups?: ManagedSkillCopyBackupCleanup[]
  destStat?: RecordedSkillTreeStat
  sourceStat?: RecordedSkillTreeStat
}

export function mergeCleanupBackups(
  existing: readonly ManagedSkillCopyBackupCleanup[] | undefined,
  next?: ManagedSkillCopyBackupCleanup
): ManagedSkillCopyBackupCleanup[] | undefined {
  const items = existing ? existing.filter((item) => !next || item.name !== next.name) : []
  if (next) {
    items.push(next)
  }
  return items.length > 0 ? items : undefined
}

/** Drops managed-copy tracking for `name` while keeping unresolved non-blocking backup cleanups. */
export function dropManagedCopyTracking(
  recorded: ManagedSkillCopyMap,
  name: string,
  record: ManagedSkillCopyEntry,
  canonicalName = name
): boolean {
  if (!record.cleanupBackups?.length) {
    return recorded.delete(name)
  }
  const current = recorded.get(canonicalName)
  if (
    name === canonicalName &&
    current !== undefined &&
    current.digest === record.digest &&
    current.previousDigest === undefined &&
    current.pendingBackup === undefined &&
    current.destStat === undefined &&
    current.sourceStat === undefined &&
    current.cleanupBackups === record.cleanupBackups
  ) {
    return false
  }
  if (name !== canonicalName) {
    recorded.delete(name)
  }
  recorded.set(canonicalName, { digest: record.digest, cleanupBackups: record.cleanupBackups })
  return true
}

export type ManagedSkillCopyMap = Map<string, ManagedSkillCopyEntry>

export type ReadManagedSkillCopiesResult =
  | { status: 'ok'; entries: ManagedSkillCopyMap }
  | { status: 'unreadable' }

export function matchesManagedCopyDigest(record: ManagedSkillCopyEntry, digest: string): boolean {
  return digest === record.digest || digest === record.previousDigest
}

export function skillCopyBackupName(entry: string): string {
  return `.${entry}.orca-old-${process.pid}-${randomUUID()}`
}

/** Full SHA-256 verification (never relies on stat fingerprints) required before destructive removal. */
export async function verifyPristineSkillTree(
  dir: string,
  record: ManagedSkillCopyEntry
): Promise<'pristine' | 'modified' | 'unreadable'> {
  const res = await digestSkillTree(dir, { allowSkippedLinks: false })
  if (res.status === 'unreadable') {
    return 'unreadable'
  }
  return res.status === 'ok' && matchesManagedCopyDigest(record, res.digest)
    ? 'pristine'
    : 'modified'
}

function isValidSkillEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.startsWith('.') &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes(':') &&
    !name.includes('\0')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseTreeStat(value: unknown): RecordedSkillTreeStat | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const { fingerprint, fileCount, totalBytes, maxTimestampMs, verifiedAtMs } = value
  if (
    typeof fingerprint !== 'string' ||
    !SHA256_HEX.test(fingerprint) ||
    typeof fileCount !== 'number' ||
    !Number.isInteger(fileCount) ||
    fileCount < 0 ||
    typeof totalBytes !== 'number' ||
    !Number.isInteger(totalBytes) ||
    totalBytes < 0 ||
    typeof maxTimestampMs !== 'number' ||
    !Number.isFinite(maxTimestampMs) ||
    maxTimestampMs < 0 ||
    typeof verifiedAtMs !== 'number' ||
    !Number.isFinite(verifiedAtMs) ||
    verifiedAtMs < 0
  ) {
    return undefined
  }
  return { fingerprint, fileCount, totalBytes, maxTimestampMs, verifiedAtMs }
}

const PENDING_BACKUP_SUFFIX = /^\d+-[a-zA-Z0-9-]+$/u

function isValidBackupName(backupName: string, entry: string): boolean {
  const marker = '.orca-old-'
  const prefixLen = 1 + entry.length + marker.length
  return (
    backupName.length > prefixLen &&
    backupName.startsWith('.') &&
    backupName.slice(1, 1 + entry.length).toLowerCase() === entry.toLowerCase() &&
    backupName.slice(1 + entry.length, prefixLen) === marker &&
    !backupName.includes('/') &&
    !backupName.includes('\\') &&
    !backupName.includes(':') &&
    !backupName.includes('\0') &&
    PENDING_BACKUP_SUFFIX.test(backupName.slice(prefixLen))
  )
}

function parseCleanupBackups(
  name: string,
  value: unknown,
  pendingBackup?: string
): ManagedSkillCopyBackupCleanup[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const byName = new Map<string, ManagedSkillCopyBackupCleanup>()
  for (const item of value) {
    if (!isRecord(item) || typeof item.name !== 'string' || !isValidBackupName(item.name, name)) {
      return null
    }
    if (item.name === pendingBackup) {
      return null
    }
    if (item.status === 'retiring') {
      byName.set(item.name, { name: item.name, status: 'retiring' })
    } else if (
      item.status === 'unverified' &&
      typeof item.digest === 'string' &&
      SHA256_HEX.test(item.digest)
    ) {
      byName.set(item.name, { name: item.name, status: 'unverified', digest: item.digest })
    } else {
      return null
    }
  }
  return [...byName.values()]
}

function parseCopyEntry(name: string, value: unknown): ManagedSkillCopyEntry | null {
  if (typeof value === 'string' && SHA256_HEX.test(value)) {
    return { digest: value }
  }
  if (!isRecord(value)) {
    return null
  }
  const { digest, previousDigest, pendingBackup, cleanupBackups } = value
  if (typeof digest !== 'string' || !SHA256_HEX.test(digest)) {
    return null
  }
  const entry: ManagedSkillCopyEntry = { digest }
  if (previousDigest !== undefined) {
    if (typeof previousDigest !== 'string' || !SHA256_HEX.test(previousDigest)) {
      return null
    }
    entry.previousDigest = previousDigest
  }
  if (pendingBackup !== undefined) {
    if (typeof pendingBackup !== 'string' || !isValidBackupName(pendingBackup, name)) {
      return null
    }
    entry.pendingBackup = pendingBackup
  }
  if (cleanupBackups !== undefined) {
    const parsedCleanups = parseCleanupBackups(name, cleanupBackups, entry.pendingBackup)
    if (!parsedCleanups) {
      return null
    }
    if (parsedCleanups.length > 0) {
      entry.cleanupBackups = parsedCleanups
    }
  }
  const destStat = parseTreeStat(value.destStat)
  if (destStat) {
    entry.destStat = destStat
  }
  const sourceStat = parseTreeStat(value.sourceStat)
  if (sourceStat) {
    entry.sourceStat = sourceStat
  }
  return entry
}

/** Reads the manifest. Only confirmed absence (`ENOENT`/`ENOTDIR`) yields an empty map; read or
 *  permission failures return `unreadable` so callers never overwrite existing tracking records. */
export async function readManagedSkillCopies(
  home: string,
  realHome: string
): Promise<ReadManagedSkillCopiesResult> {
  const manifestPath = join(realHome, COPIES_MANIFEST_DIR, COPIES_MANIFEST_FILE)
  const dirState = await lstat(join(home, COPIES_MANIFEST_DIR)).then(
    () => 'present' as const,
    (error) => (isDefinitiveAbsence(error) ? ('missing' as const) : ('unreadable' as const))
  )
  if (dirState === 'missing') {
    manifestCache.delete(manifestPath)
    return { status: 'ok', entries: new Map() }
  }
  const fileStat =
    dirState === 'present' &&
    (await realFolderUnderRoot(home, realHome, [COPIES_MANIFEST_DIR])) === 'real'
      ? await lstat(manifestPath, { bigint: true }).catch((error: unknown) =>
          isDefinitiveAbsence(error) ? null : ('unreadable' as const)
        )
      : ('unreadable' as const)
  if (fileStat === null) {
    manifestCache.delete(manifestPath)
    return { status: 'ok', entries: new Map() }
  }
  if (fileStat === 'unreadable' || !fileStat.isFile()) {
    manifestCache.delete(manifestPath)
    return { status: 'unreadable' }
  }
  let missingOnRead = false
  const loaded = await manifestCache.readAfterStat(manifestPath, fileStat, async () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(manifestPath, 'utf8'))
    } catch (error) {
      missingOnRead = isDefinitiveAbsence(error)
      return null
    }
    if (
      !isRecord(parsed) ||
      parsed.version !== COPIES_MANIFEST_VERSION ||
      !isRecord(parsed.entries)
    ) {
      return null
    }
    const entries: ManagedSkillCopyMap = new Map()
    for (const [name, value] of Object.entries(parsed.entries)) {
      const entry = isValidSkillEntryName(name) ? parseCopyEntry(name, value) : null
      if (entry) {
        entries.set(name, Object.freeze(entry))
      }
    }
    return entries
  })
  if (loaded) {
    return { status: 'ok', entries: new Map(loaded) }
  }
  return missingOnRead ? { status: 'ok', entries: new Map() } : { status: 'unreadable' }
}

export async function writeManagedSkillCopies(
  home: string,
  realHome: string,
  entries: ReadonlyMap<string, ManagedSkillCopyEntry>
): Promise<void> {
  const state = await realFolderUnderRoot(home, realHome, [COPIES_MANIFEST_DIR])
  const manifestPath = join(realHome, COPIES_MANIFEST_DIR, COPIES_MANIFEST_FILE)
  manifestCache.delete(manifestPath)
  if (entries.size === 0) {
    if (state === 'real') {
      const existing = await lstat(manifestPath).catch(() => null)
      if (existing?.isFile()) {
        await rm(manifestPath, { force: true })
      }
    }
    return
  }
  // Refuse to publish untracked copies when `.orca` is not a real folder we can record into.
  if (state === 'other') {
    throw new Error('bot-skill-copies-manifest-unavailable')
  }
  if (state === 'missing') {
    await mkdir(join(realHome, COPIES_MANIFEST_DIR), { recursive: true })
  }
  const sortedEntries = Object.fromEntries(
    [...entries.entries()].sort(([left], [right]) => compareCodeUnits(left, right))
  )
  const payload = `${JSON.stringify({ version: COPIES_MANIFEST_VERSION, entries: sortedEntries }, null, 2)}\n`
  await writeFileDurable(durableWriteTempPath(manifestPath), manifestPath, payload)
}
