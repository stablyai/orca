import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { MERGE_PENDING_SUFFIX, lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { warnClaudeProfile, type ClaudeProfileReport } from '../claude-profile-report'
import { CLAUDE_PROFILE_HISTORY_DIRS } from './claude-profile-history'
import { pendingGeneration } from './claude-profile-prompt-history'
import { sameClaudeProfilePath } from './claude-profile-source'

const HISTORY = 'history.jsonl'
const SUFFIX = MERGE_PENDING_SUFFIX.replaceAll('.', '\\.')

/** Names the folder a set-aside merge waits for, so it returns only when that folder is shared again. */
function folderTag(folder: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? resolve(folder).toLowerCase() : resolve(folder)
  return createHash('sha256').update(path).digest('hex').slice(0, 8)
}

async function renameUnlessAbsent(from: string, to: string): Promise<void> {
  await renameFileWithWindowsRetryAsync(from, to).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  })
}

// Each prompt cursor moves before its file, so an interrupted move never leaves a stale cursor.
async function setAside(home: string, stamp: number, tag: string): Promise<void> {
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
async function bringBack(home: string, tag: string, report: ClaudeProfileReport): Promise<void> {
  const entries = (await readdir(home)).sort()
  for (const name of CLAUDE_PROFILE_HISTORY_DIRS) {
    const kept = new RegExp(`^${name}\\.\\d+\\.${tag}${SUFFIX}$`)
    for (const entry of entries.filter((candidate) => kept.test(candidate))) {
      const pending = join(home, `${name}${MERGE_PENDING_SUFFIX}`)
      if (await lstatIfPresent(pending)) {
        warnClaudeProfile(report, name, new Error(`Unmerged history kept in ${join(home, entry)}`))
        continue
      }
      await renameFileWithWindowsRetryAsync(join(home, entry), pending)
    }
  }
  const prompts = new RegExp(`^history\\.jsonl\\.(\\d+)\\.${tag}${SUFFIX}(?:-(\\d+))?$`)
  const keptPrompts = entries
    .map((entry) => ({ entry, match: prompts.exec(entry) }))
    .filter((item) => item.match !== null)
    .sort(
      (left, right) =>
        Number(left.match![1]) - Number(right.match![1]) ||
        Number(left.match![2] ?? 0) - Number(right.match![2] ?? 0)
    )
  for (const { entry } of keptPrompts) {
    const pending = await freePromptPending(home)
    await renameFileWithWindowsRetryAsync(join(home, entry), pending)
    await renameUnlessAbsent(join(home, `${entry}.offset`), `${pending}.offset`)
  }
}

/**
 * Unfinished merges stay bound to the folder they were waiting for: set aside when sharing moves
 * to another folder, brought back when their folder is shared again, never drained into another.
 * Returns `destination`, the folder they wait for from now on.
 */
export async function bindClaudeProfileHistoryStaging(args: {
  profileHome: string
  waitingFor: string
  destination: string
  platform: NodeJS.Platform
  report: ClaudeProfileReport
}): Promise<string> {
  const { profileHome, waitingFor, destination, platform } = args
  if (!sameClaudeProfilePath(waitingFor, destination, platform)) {
    await setAside(profileHome, Date.now(), folderTag(waitingFor, platform))
  }
  await bringBack(profileHome, folderTag(destination, platform), args.report)
  return destination
}
