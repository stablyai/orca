import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { MERGE_PENDING_SUFFIX, lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { warnClaudeProfile, type ClaudeProfileReport } from '../claude-profile-report'
import { CLAUDE_PROFILE_HISTORY_DIRS } from './claude-profile-history'
import { pendingGeneration } from './claude-profile-prompt-history'
import { canonicalClaudeProfilePath, sameClaudeProfilePath } from './claude-profile-source'

const HISTORY = 'history.jsonl'
const SUFFIX = MERGE_PENDING_SUFFIX.replaceAll('.', '\\.')

/** A short name for a folder in set-aside names; the manifest holds the full path. */
function folderTag(folder: string, platform: NodeJS.Platform): string {
  const canonical = canonicalClaudeProfilePath(folder, platform)
  return createHash('sha256').update(canonical).digest('hex').slice(0, 8)
}

// The tag set-aside names carried before the manifest; such copies have no manifest entry.
function legacyFolderTag(folder: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? resolve(folder).toLowerCase() : resolve(folder)
  return createHash('sha256').update(path).digest('hex').slice(0, 8)
}

type SetAsideManifest = Record<string, string>

function manifestPath(home: string): string {
  return join(dirname(home), 'history-set-aside.json')
}

async function readTextIfPresent(path: string): Promise<string> {
  return readFile(path, 'utf8').catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return ''
  })
}

async function readManifest(home: string): Promise<SetAsideManifest> {
  const text = await readTextIfPresent(manifestPath(home))
  try {
    const parsed: unknown = text ? JSON.parse(text) : {}
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      : {}
  } catch {
    return {}
  }
}

async function writeAtomically(path: string, text: string): Promise<void> {
  const staged = `${path}.${process.pid}.tmp`
  await writeFile(staged, text, { mode: 0o600 })
  await renameFileWithWindowsRetryAsync(staged, path)
}

async function renameUnlessAbsent(from: string, to: string): Promise<void> {
  await renameFileWithWindowsRetryAsync(from, to).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  })
}

// Each prompt cursor moves before its file, so an interrupted move never leaves a stale cursor.
async function setAside(
  home: string,
  stamp: number,
  folder: string,
  platform: NodeJS.Platform
): Promise<void> {
  // Recorded before any rename, so every set-aside group names the folder it waits for in full.
  const manifest = await readManifest(home)
  manifest[stamp] = canonicalClaudeProfilePath(folder, platform)
  await writeAtomically(manifestPath(home), `${JSON.stringify(manifest)}\n`)
  const tag = folderTag(folder, platform)
  for (const name of CLAUDE_PROFILE_HISTORY_DIRS) {
    await renameUnlessAbsent(
      join(home, `${name}${MERGE_PENDING_SUFFIX}`),
      join(home, `${name}.${stamp}.${tag}${MERGE_PENDING_SUFFIX}`)
    )
  }
  for (const name of await readdir(home)) {
    const generation = pendingGeneration(name)
    if (generation === null) {
      continue
    }
    const aside = join(
      home,
      `${HISTORY}.${stamp}.${tag}${MERGE_PENDING_SUFFIX}${generation ? `-${generation}` : ''}`
    )
    await renameUnlessAbsent(join(home, `${name}.offset`), `${aside}.offset`)
    await renameFileWithWindowsRetryAsync(join(home, name), aside)
  }
}

async function freePromptPending(home: string): Promise<string> {
  for (let generation = 0; ; generation++) {
    const name = `${HISTORY}${MERGE_PENDING_SUFFIX}${generation ? `-${generation}` : ''}`
    const [file, cursor] = await Promise.all([
      lstatIfPresent(join(home, name)),
      lstatIfPresent(join(home, `${name}.offset`))
    ])
    if (!file && !cursor) {
      return join(home, name)
    }
  }
}

// Each prompt file moves before its cursor: a lost cursor only replays lines deduplication drops.
async function bringBack(
  home: string,
  destination: string,
  platform: NodeJS.Platform,
  report: ClaudeProfileReport
): Promise<void> {
  const manifest = await readManifest(home)
  const tags = new Set([folderTag(destination, platform), legacyFolderTag(destination, platform)])
  // A recorded folder decides; a short tag alone only for copies set aside before the manifest.
  const waitsHere = (stamp: string, tag: string): boolean =>
    manifest[stamp] === undefined
      ? tags.has(tag)
      : sameClaudeProfilePath(manifest[stamp], destination, platform)
  const entries = (await readdir(home)).sort()
  for (const name of CLAUDE_PROFILE_HISTORY_DIRS) {
    const kept = new RegExp(`^${name}\\.(\\d+)\\.([0-9a-f]{8})${SUFFIX}$`)
    for (const entry of entries) {
      const match = kept.exec(entry)
      if (!match || !waitsHere(match[1], match[2])) {
        continue
      }
      const pending = join(home, `${name}${MERGE_PENDING_SUFFIX}`)
      if (await lstatIfPresent(pending)) {
        warnClaudeProfile(report, name, new Error(`Unmerged history kept in ${join(home, entry)}`))
        continue
      }
      await renameFileWithWindowsRetryAsync(join(home, entry), pending)
    }
  }
  const prompts = new RegExp(`^history\\.jsonl\\.(\\d+)\\.([0-9a-f]{8})${SUFFIX}(?:-(\\d+))?$`)
  const keptPrompts = entries
    .map((entry) => ({ entry, match: prompts.exec(entry) }))
    .filter((item) => item.match !== null && waitsHere(item.match[1], item.match[2]))
    .sort(
      (left, right) =>
        Number(left.match![1]) - Number(right.match![1]) ||
        Number(left.match![3] ?? 0) - Number(right.match![3] ?? 0)
    )
  for (const { entry } of keptPrompts) {
    const pending = await freePromptPending(home)
    await renameFileWithWindowsRetryAsync(join(home, entry), pending)
    await renameUnlessAbsent(join(home, `${entry}.offset`), `${pending}.offset`)
  }
  await pruneManifest(home, manifest)
}

async function pruneManifest(home: string, manifest: SetAsideManifest): Promise<void> {
  const remaining = await readdir(home)
  const live = Object.fromEntries(
    Object.entries(manifest).filter(([stamp]) =>
      remaining.some((entry) => entry.includes(`.${stamp}.`))
    )
  )
  if (Object.keys(live).length !== Object.keys(manifest).length) {
    await writeAtomically(manifestPath(home), `${JSON.stringify(live)}\n`)
  }
}

/**
 * Unfinished merges stay bound to the folder they were waiting for: set aside when sharing moves
 * to another folder, brought back when their folder is shared again, never drained into another.
 * The folder they wait for is recorded beside the profile, so an interrupted switch never guesses.
 */
export async function bindClaudeProfileHistoryStaging(args: {
  profileHome: string
  /** The folder staging waits for when nothing was recorded: the one last shared from. */
  fallback: string
  destination: string
  platform: NodeJS.Platform
  report: ClaudeProfileReport
}): Promise<void> {
  const { profileHome, destination, platform } = args
  const marker = join(dirname(profileHome), 'history-staging-for')
  const recorded = (await readTextIfPresent(marker)).trim()
  const waitingFor = recorded || args.fallback
  if (!sameClaudeProfilePath(waitingFor, destination, platform)) {
    await setAside(profileHome, Date.now(), waitingFor, platform)
  }
  // Recorded before anything drains into `destination`, so later runs know where staging belongs.
  if (!recorded || !sameClaudeProfilePath(recorded, destination, platform)) {
    await writeAtomically(marker, `${canonicalClaudeProfilePath(destination, platform)}\n`)
  }
  await bringBack(profileHome, destination, platform, args.report)
}
