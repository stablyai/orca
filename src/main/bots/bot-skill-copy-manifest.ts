// Manifest persistence and digest verification for Orca-managed bot skill copies.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import type { RecordedSkillTreeStat } from './bot-skill-copy-stat-cache'
import { compareCodeUnits, digestSkillTree, inspectPathState } from './bot-skill-copy-tree'

const COPIES_MANIFEST_DIR = '.orca'
const COPIES_MANIFEST_FILE = 'bot-skill-copies.json'
const COPIES_MANIFEST_VERSION = 1
const SHA256_HEX = /^[a-f0-9]{64}$/u

/** Recorded pristine digest(s), optional pending backup name, and stat fingerprints for one copy. */
export type ManagedSkillCopyEntry = {
  digest: string
  previousDigest?: string
  pendingBackup?: string
  destStat?: RecordedSkillTreeStat
  sourceStat?: RecordedSkillTreeStat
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

export function skillCopyStagingPath(
  agentSkillsDir: string,
  entry: string,
  role: 'stage' | 'old'
): string {
  // Matches `isSkillStagingEntryName` (`.*.orca-*`) so skill walkers ignore in-flight directories.
  return join(
    agentSkillsDir,
    role === 'old'
      ? skillCopyBackupName(entry)
      : `.${entry}.orca-stage-${process.pid}-${randomUUID()}`
  )
}

export async function isSourceSkillConfirmedAbsent(
  realHome: string,
  entry: string
): Promise<boolean> {
  const dirState = await inspectPathState(join(realHome, BOT_OWN_SKILLS_FOLDER, entry))
  if (dirState.state !== 'present') {
    return dirState.state === 'missing'
  }
  if (!dirState.stat.isDirectory() || dirState.stat.isSymbolicLink()) {
    return true
  }
  return (
    (await inspectPathState(join(realHome, BOT_OWN_SKILLS_FOLDER, entry, 'SKILL.md'))).state ===
    'missing'
  )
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

function isValidPendingBackupName(backupName: string, entry: string): boolean {
  const prefix = `.${entry}.orca-old-`
  return (
    backupName.startsWith(prefix) &&
    !backupName.includes('/') &&
    !backupName.includes('\\') &&
    !backupName.includes(':') &&
    !backupName.includes('\0') &&
    PENDING_BACKUP_SUFFIX.test(backupName.slice(prefix.length))
  )
}

function parseCopyEntry(name: string, value: unknown): ManagedSkillCopyEntry | null {
  if (typeof value === 'string' && SHA256_HEX.test(value)) {
    return { digest: value }
  }
  if (!isRecord(value)) {
    return null
  }
  const { digest, previousDigest, pendingBackup } = value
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
    if (typeof pendingBackup !== 'string' || !isValidPendingBackupName(pendingBackup, name)) {
      return null
    }
    entry.pendingBackup = pendingBackup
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
  const orcaDir = join(home, COPIES_MANIFEST_DIR)
  const dirState = await inspectPathState(orcaDir)
  if (dirState.state === 'missing') {
    return { status: 'ok', entries: new Map() }
  }
  if (dirState.state === 'unreadable') {
    return { status: 'unreadable' }
  }
  if ((await realFolderUnderRoot(home, realHome, [COPIES_MANIFEST_DIR])) !== 'real') {
    return { status: 'unreadable' }
  }
  const manifestPath = join(realHome, COPIES_MANIFEST_DIR, COPIES_MANIFEST_FILE)
  const fileState = await inspectPathState(manifestPath)
  if (fileState.state === 'missing') {
    return { status: 'ok', entries: new Map() }
  }
  if (fileState.state === 'unreadable' || !fileState.stat.isFile()) {
    return { status: 'unreadable' }
  }
  let raw: string
  try {
    raw = await readFile(manifestPath, 'utf8')
  } catch (error) {
    return isDefinitiveAbsence(error)
      ? { status: 'ok', entries: new Map() }
      : { status: 'unreadable' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { status: 'unreadable' }
  }
  if (!isRecord(parsed) || parsed.version !== COPIES_MANIFEST_VERSION) {
    return { status: 'unreadable' }
  }
  const record = parsed.entries
  if (!isRecord(record)) {
    return { status: 'unreadable' }
  }
  const entries: ManagedSkillCopyMap = new Map()
  for (const [name, value] of Object.entries(record)) {
    const entry = isValidSkillEntryName(name) ? parseCopyEntry(name, value) : null
    if (entry) {
      entries.set(name, entry)
    }
  }
  return { status: 'ok', entries }
}

export async function writeManagedSkillCopies(
  home: string,
  realHome: string,
  entries: ReadonlyMap<string, ManagedSkillCopyEntry>
): Promise<void> {
  const state = await realFolderUnderRoot(home, realHome, [COPIES_MANIFEST_DIR])
  const manifestPath = join(realHome, COPIES_MANIFEST_DIR, COPIES_MANIFEST_FILE)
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
