// Manifest persistence and read-side normalization for Orca-managed bot skill copies.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import type { ScannedSkill } from './bot-skill-projects'
import { readSkillTreeDigestFast, type RecordedSkillTreeStat } from './bot-skill-copy-stat-cache'
import {
  compareCodeUnits,
  digestSkillTree,
  inspectPathState,
  normalizeSkillEntryKey,
  relativeWithinSkillFolder,
  sameSkillPath
} from './bot-skill-copy-tree'

const COPIES_MANIFEST_DIR = '.orca'
const COPIES_MANIFEST_FILE = 'bot-skill-copies.json'
const COPIES_MANIFEST_VERSION = 1
const SHA256_HEX = /^[a-f0-9]{64}$/u

/** Recorded pristine digest(s) and optional stat fingerprints for one copy. */
export type ManagedSkillCopyEntry = {
  digest: string
  previousDigest?: string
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

export function skillCopyStagingPath(
  agentSkillsDir: string,
  entry: string,
  role: 'stage' | 'old'
): string {
  // Matches `isSkillStagingEntryName` (`.*.orca-*`) so skill walkers ignore in-flight directories.
  return join(agentSkillsDir, `.${entry}.orca-${role}-${process.pid}-${randomUUID()}`)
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

function parseCopyEntry(value: unknown): ManagedSkillCopyEntry | null {
  if (typeof value === 'string' && SHA256_HEX.test(value)) {
    return { digest: value }
  }
  if (!isRecord(value)) {
    return null
  }
  const { digest, previousDigest } = value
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
    const entry = isValidSkillEntryName(name) ? parseCopyEntry(value) : null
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

/** Maps skills discovered inside pristine managed copies under `.agents/skills` back to their
 *  canonical `skills/<entry>` folders (and hides orphaned pristine copies) for Settings and Share. */
export async function normalizeManagedAgentSkills(args: {
  home: string
  realHome: string
  ownSkills: readonly (ScannedSkill & { entry: string })[]
  scanned: readonly ScannedSkill[]
  platform: NodeJS.Platform
  signal?: AbortSignal
}): Promise<ScannedSkill[]> {
  const { home, realHome, ownSkills, scanned, platform, signal } = args
  if (scanned.length === 0) {
    return []
  }
  const manifest = await readManagedSkillCopies(home, realHome)
  if (manifest.status !== 'ok' || manifest.entries.size === 0) {
    return [...scanned]
  }
  if ((await realFolderUnderRoot(home, realHome, ['.agents', 'skills'])) !== 'real') {
    return [...scanned]
  }
  const agentSkillsDir = join(realHome, '.agents', 'skills')
  const manifestByKey = new Map(
    [...manifest.entries.entries()].map(([entry, record]) => [
      normalizeSkillEntryKey(entry, platform),
      { entry, record }
    ])
  )
  const ownByKey = new Map(
    ownSkills.map((skill) => [normalizeSkillEntryKey(skill.entry, platform), skill])
  )
  const pristineCache = new Map<string, boolean>()
  const isPristineCopy = async (entry: string, record: ManagedSkillCopyEntry): Promise<boolean> => {
    const cached = pristineCache.get(entry)
    if (cached !== undefined) {
      return cached
    }
    const copyDir = join(agentSkillsDir, entry)
    const entryStat = await lstat(copyDir).catch(() => null)
    let ok = false
    if (
      entryStat !== null &&
      entryStat.isDirectory() &&
      !entryStat.isSymbolicLink() &&
      sameSkillPath(await realpath(copyDir).catch(() => null), copyDir, platform)
    ) {
      const result = await readSkillTreeDigestFast({
        dir: copyDir,
        allowSkippedLinks: false,
        expectedDigest: record.previousDigest === undefined ? record.digest : undefined,
        recordedStat: record.previousDigest === undefined ? record.destStat : undefined,
        platform,
        signal
      })
      ok = result.status === 'ok' && matchesManagedCopyDigest(record, result.digest)
    }
    pristineCache.set(entry, ok)
    return ok
  }

  const result: ScannedSkill[] = []
  for (const skill of scanned) {
    signal?.throwIfAborted()
    const relFromAgentDir = relativeWithinSkillFolder(agentSkillsDir, skill.folder, platform)
    if (relFromAgentDir) {
      const sepIndex = relFromAgentDir.indexOf(sep)
      const topEntry = sepIndex === -1 ? relFromAgentDir : relFromAgentDir.slice(0, sepIndex)
      const nestedRel = sepIndex === -1 ? '' : relFromAgentDir.slice(sepIndex + 1)
      const hit = manifestByKey.get(normalizeSkillEntryKey(topEntry, platform))
      if (hit && (await isPristineCopy(hit.entry, hit.record))) {
        const source = ownByKey.get(normalizeSkillEntryKey(hit.entry, platform))
        if (source) {
          const folder = nestedRel ? join(source.folder, nestedRel) : source.folder
          result.push({ ...skill, folder, skillFile: join(folder, 'SKILL.md') })
        }
        continue
      }
    }
    result.push(skill)
  }
  return result
}
