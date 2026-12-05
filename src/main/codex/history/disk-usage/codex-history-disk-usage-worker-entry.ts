import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { CodexHistoryDiskUsage } from '../../../../shared/workspace-cleanup/codex-history-disk-usage'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import {
  assertOwnedHostCodexManagedHomePath,
  UntrustedManagedCodexHomeError
} from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import type {
  CodexHistoryCwdTallyRequest,
  CodexHistoryDiskUsageBudget,
  CodexHistoryDiskUsageWorkerRequest
} from './codex-history-disk-usage-worker-protocol'
import { createCodexHistoryCwdTally, type CodexHistoryCwdTally } from './codex-history-cwd-tally'
import { openDirectorySync } from '../../../../shared/open-directory'

// Sync calls on purpose: this file runs only on its worker thread, and per-file async stats would
// cost ~50x more and occupy the libuv pool Electron main shares.

// `.orca-legacy-copy.<attempt>`: an old session copy's own bytes, kept once its name points at the source.
const ROLLOUT_FILE = /^rollout-.*\.jsonl(?:\.zst|\.orca-legacy-copy\.\d+)?$/
// Live, archived, twins set aside when history was shared, and `<folder>[.<ms>].orca-profile-merge` conflicts.
const HISTORY_FOLDERS = ['sessions', 'archived_sessions', '.orca-set-aside-rollouts']
const MERGE_PENDING_FOLDER = /\.orca-profile-merge$/
const DATE_PATTERNS = [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/]

type WalkRole = 'total' | 'archived' | 'sessions'
type WalkTarget = { dir: string; role: WalkRole; depth: number }
type Walk = {
  usage: CodexHistoryDiskUsage
  entries: number
  maxEntries: number
  deadline: number
  visitedFolders: Set<string>
  tally?: CodexHistoryCwdTally
}

/** Absence is an empty folder; anything else unread makes the total a lower bound. */
function noteFailure(walk: Walk, error: unknown): void {
  if (!isDefinitiveAbsence(error)) {
    walk.usage.complete = false
  }
}

function overBudget(walk: Walk): boolean {
  // Every step counts, folders included, so empty or slow folders can't outrun the deadline.
  walk.entries += 1
  if (walk.entries > walk.maxEntries || Date.now() > walk.deadline) {
    walk.usage.complete = false
    return true
  }
  return false
}

/** Home entries count toward the budget too: a home's listing is streamed like any folder. */
function addHistoryFolders(walk: Walk, home: string, folders: string[]): boolean {
  folders.push(...HISTORY_FOLDERS.map((name) => join(home, name)))
  let handle
  try {
    handle = openDirectorySync(home)
  } catch (error) {
    noteFailure(walk, error)
    return true
  }
  try {
    for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
      if (overBudget(walk)) {
        return false
      }
      if (entry.isDirectory() && MERGE_PENDING_FOLDER.test(entry.name)) {
        folders.push(join(home, entry.name))
      }
    }
    return true
  } catch (error) {
    noteFailure(walk, error)
    return true
  } finally {
    handle.closeSync()
  }
}

/** Streams one folder's entries so the budget holds inside a huge folder too. */
async function walkFolder(
  walk: Walk,
  { dir, role, depth }: WalkTarget,
  pending: WalkTarget[],
  seenFiles: Set<string>,
  platform: NodeJS.Platform
): Promise<boolean> {
  if (overBudget(walk)) {
    return false
  }
  // Queued paths are real paths: one that no longer resolves to itself (it or a parent became a
  // link since it was listed) is not walked through, and the total says "at least".
  if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) {
    walk.usage.complete = false
    return true
  }
  if (walk.visitedFolders.has(dir)) {
    return true
  }
  walk.visitedFolders.add(dir)
  // Counted only if the folder still resolves to itself afterwards: a parent swapped for a link
  // mid-listing would otherwise send the stats below outside history.
  let unlinkedRollouts = 0
  let unlinkedBytes = 0
  const foundLinked: { key: string; bytes: number }[] = []
  const datedDirs: { name: string; dir: string }[] = []
  const { tally } = walk
  const dirProtected = tally?.isProtected(dir) ?? false
  const tallyRole =
    tally?.enabled && !dirProtected && role !== 'total' && depth === (role === 'archived' ? 0 : 3)
      ? role
      : null
  const tallyStage = tally && tallyRole ? tally.beginFolder() : null
  let withinBudget = true
  const handle = openDirectorySync(dir)
  try {
    for (let child = handle.readSync(); child; child = handle.readSync()) {
      // Out of budget mid-folder: stop listing, but keep what this folder already counted.
      if (overBudget(walk)) {
        withinBudget = false
        break
      }
      const path = join(dir, child.name)
      if (child.isDirectory()) {
        if (role === 'sessions' && !dirProtected && DATE_PATTERNS[depth]?.test(child.name)) {
          datedDirs.push({ name: child.name, dir: path })
        } else {
          pending.push({ dir: path, role: 'total', depth: 0 })
        }
        continue
      }
      if (!child.isFile() || !ROLLOUT_FILE.test(child.name)) {
        continue
      }
      let stats
      try {
        stats = lstatSync(path, { bigint: true })
      } catch (error) {
        noteFailure(walk, error)
        continue
      }
      if (!stats.isFile()) {
        continue
      }
      const key = stats.nlink > 1n && stats.ino !== 0n ? `${stats.dev}:${stats.ino}` : null
      // Allocated blocks are what the disk gives back (APFS compresses many rollouts); Windows reports none.
      const bytes = Number(platform === 'win32' ? stats.size : stats.blocks * 512n)
      if (key === null) {
        unlinkedRollouts += 1
        unlinkedBytes += bytes
      } else {
        foundLinked.push({ key, bytes })
      }
      if (tally && tallyStage && tallyRole) {
        const read = tally.observe(tallyStage, tallyRole, path, child.name, key, stats, bytes)
        if (read) {
          await read
        }
        if (tallyStage.capped) {
          withinBudget = false
          break
        }
      }
    }
  } finally {
    handle.closeSync()
  }
  if (realpathSync(dir) !== dir) {
    walk.usage.complete = false
    return withinBudget
  }
  // Push descending so LIFO pop visits oldest date folders first.
  datedDirs.sort((a, b) => b.name.localeCompare(a.name))
  datedDirs.forEach((s) => pending.push({ dir: s.dir, role: 'sessions', depth: depth + 1 }))
  walk.usage.rollouts += unlinkedRollouts
  walk.usage.bytes += unlinkedBytes
  for (const { key, bytes } of foundLinked) {
    if (!seenFiles.has(key)) {
      seenFiles.add(key)
      walk.usage.rollouts += 1
      walk.usage.bytes += bytes
    }
  }
  if (tally && tallyStage && !tally.commitFolder(tallyStage)) {
    walk.usage.complete = false
    return false
  }
  return withinBudget
}

export type CodexHistoryDiskUsageMeasurement = {
  usage: CodexHistoryDiskUsage
  bytesByCwd?: [string, number][]
}

/**
 * Sums rollouts in every history folder of the given Codex homes, reading metadata only unless
 * `cwdTally` is provided (which adds a 4 KB header read per sweep-eligible rollout). Links inside
 * them are never followed; a linked home folder is resolved and walked once.
 */
export async function measureCodexHistoryDiskUsage(
  homes: readonly string[],
  budget: CodexHistoryDiskUsageBudget,
  platform: NodeJS.Platform = process.platform,
  cwdTally?: CodexHistoryCwdTallyRequest
): Promise<CodexHistoryDiskUsageMeasurement> {
  const walk: Walk = {
    usage: { bytes: 0, rollouts: 0, complete: true },
    entries: 0,
    maxEntries: budget.maxEntries,
    deadline: Date.now() + budget.timeMs,
    visitedFolders: new Set()
  }
  const tally = cwdTally
    ? createCodexHistoryCwdTally(
        cwdTally,
        () => overBudget(walk),
        (e) => noteFailure(walk, e)
      )
    : undefined
  walk.tally = tally
  const seenFiles = new Set<string>()
  const seenFolders = new Set<string>()
  const folders: string[] = []
  // One home can arrive under two spellings (a trailing slash, a link); list each once.
  const seenHomes = new Set<string>()
  // Owned sweep homes first so they claim shared real folders ahead of import-only homes.
  for (const home of cwdTally ? [...cwdTally.sweepHomes, ...homes] : homes) {
    let real: string
    try {
      real = realpathSync(home)
    } catch (error) {
      noteFailure(walk, error)
      continue
    }
    if (seenHomes.has(real)) {
      continue
    }
    seenHomes.add(real)
    if (!addHistoryFolders(walk, real, folders)) {
      return { usage: walk.usage, ...(tally ? { bytesByCwd: [] } : {}) }
    }
  }
  const buckets: Record<WalkRole, WalkTarget[]> = { total: [], sessions: [], archived: [] }
  for (const folder of folders) {
    if (overBudget(walk)) {
      return { usage: walk.usage, ...(tally ? { bytesByCwd: [] } : {}) }
    }
    try {
      const real = realpathSync(folder)
      if (!seenFolders.has(real)) {
        seenFolders.add(real)
        const role: WalkRole = tally ? tally.roleForFolder(folder, real) : 'total'
        buckets[role].push({ dir: real, role, depth: 0 })
      }
    } catch (error) {
      noteFailure(walk, error)
    }
  }
  // LIFO stack: pop archived_sessions first, then sessions (oldest first), then total-only folders.
  const pending: WalkTarget[] = [...buckets.total, ...buckets.sessions, ...buckets.archived]
  while (pending.length > 0) {
    try {
      if (!(await walkFolder(walk, pending.pop()!, pending, seenFiles, platform))) {
        break
      }
    } catch (error) {
      noteFailure(walk, error)
    }
  }
  if (!tally) {
    return { usage: walk.usage }
  }
  const { bytesByCwd, capped } = tally.finalize()
  walk.usage.complete &&= !capped
  return { usage: walk.usage, bytesByCwd }
}

// Imported without a parent port only by its test.
const port = parentPort
if (port) {
  installWorkerSendLedger('orca-codex-history-disk-usage')
  port.on('message', async (request: CodexHistoryDiskUsageWorkerRequest) => {
    try {
      const accountHomes: string[] = []
      let unreadableAccount = false
      // The deleter's ownership rule (codex-host-rollout-homes), checked here since it reads sync.
      for (const { accountsRoot, accountId } of request.accounts) {
        const home = join(accountsRoot, accountId, 'home')
        try {
          assertOwnedHostCodexManagedHomePath({
            candidatePath: home,
            managedAccountsRoot: accountsRoot,
            systemCodexHomePath: request.systemCodexHomePath,
            expectedAccountId: accountId
          })
          accountHomes.push(home)
        } catch (error) {
          unreadableAccount ||= !(error instanceof UntrustedManagedCodexHomeError)
        }
      }
      const cwdTally = request.cwdTally
        ? { ...request.cwdTally, sweepHomes: [...request.cwdTally.sweepHomes, ...accountHomes] }
        : undefined
      const { usage, bytesByCwd } = await measureCodexHistoryDiskUsage(
        [...request.homes, ...accountHomes],
        request.budget,
        process.platform,
        cwdTally
      )
      port.postMessage({
        id: request.id,
        ok: true,
        // An account home that couldn't be checked may hold history this total misses.
        usage: unreadableAccount ? { ...usage, complete: false } : usage,
        ...(bytesByCwd ? { bytesByCwd } : {})
      })
    } catch (error) {
      port.postMessage({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  })
}
