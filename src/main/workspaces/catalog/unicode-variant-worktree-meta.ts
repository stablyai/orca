import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { composeWorktreeId, worktreeIdentityKey } from '../../../shared/worktree/id'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForRepo,
  type HostQualifiedWorktreeMetaStore
} from '../../persistence/host-qualified-worktree-meta'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { isAscii } from './worktree-retention-path-comparison'
import { adoptWindowsSeparatorWorktreeMeta } from './windows-separator-worktree-meta'

type AdoptStore = HostQualifiedWorktreeMetaStore & {
  adoptWorktreeIdentity?: Store['adoptWorktreeIdentity']
}

// One budget for every repo listed in a synchronous turn; the fleet join lists them all in one turn.
type TurnBudget = {
  deadline: number
  // Whether this turn has attempted a move yet, and the slowest move it has made.
  attempted: boolean
  slowestMs: number
}

type AdoptionProgress = {
  // Repos with nothing adoptable left during full listings; later full listings skip them.
  checkedRepoIds: Set<string>
  checkedSeparatorsRepoIds: Set<string>
  // Pre-existing non-ASCII stored metadata IDs per repo, keyed by identity key. Only shrinks as targets settle.
  pendingNonAsciiMetaByRepo: Map<string, Map<string, string[]>>
  // Stale ids the store refused to move, so refusals cannot starve later batches.
  refusedIds: Set<string>
  turn: TurnBudget | null
}

// Each move copies whole session records, so a turn stops adopting once it has spent this long.
const ADOPTION_BUDGET_MS = 3

// Stale spellings predate #51828 and nothing writes new ones, so each repo finishes once per process.
const progressByStore = new WeakMap<AdoptStore, AdoptionProgress>()

function adoptionProgress(store: AdoptStore): AdoptionProgress {
  let progress = progressByStore.get(store)
  if (!progress) {
    progress = {
      checkedRepoIds: new Set(),
      checkedSeparatorsRepoIds: new Set(),
      pendingNonAsciiMetaByRepo: new Map(),
      refusedIds: new Set(),
      turn: null
    }
    progressByStore.set(store, progress)
  }
  return progress
}

function turnBudget(progress: AdoptionProgress, now: number): TurnBudget {
  if (!progress.turn) {
    progress.turn = { deadline: now + ADOPTION_BUDGET_MS, attempted: false, slowestMs: 0 }
    // The next turn starts with a fresh budget.
    setImmediate(() => {
      progress.turn = null
    })
  }
  return progress.turn
}

function pendingNonAsciiMetaForRepo(
  progress: AdoptionProgress,
  store: AdoptStore,
  repo: Repo
): Map<string, string[]> {
  let pending = progress.pendingNonAsciiMetaByRepo.get(repo.id)
  if (!pending) {
    pending = new Map()
    for (const id of Object.keys(readAllWorktreeMetaForRepo(store, repo))) {
      if (isAscii(id)) {
        continue
      }
      const key = worktreeIdentityKey(id)
      const ids = pending.get(key)
      if (ids) {
        ids.push(id)
      } else {
        pending.set(key, [id])
      }
    }
    progress.pendingNonAsciiMetaByRepo.set(repo.id, pending)
  }
  return pending
}

function adoptOneTargetUnicodeVariantWorktreeMeta(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  progress: AdoptionProgress
): boolean {
  if (gitWorktrees.every((row) => isAscii(row.path))) {
    return false
  }
  const pending = pendingNonAsciiMetaForRepo(progress, store, repo)
  if (pending.size === 0) {
    return false
  }
  // Identity key -> listed id; null when Git lists two spellings of one path.
  const listedIdByKey = new Map<string, string | null>()
  for (const row of gitWorktrees) {
    if (isAscii(row.path)) {
      continue
    }
    const listedId = composeWorktreeId(repo.id, row.path)
    const key = worktreeIdentityKey(listedId)
    listedIdByKey.set(key, listedIdByKey.has(key) ? null : listedId)
  }
  let adopted = false
  for (const [key, listedId] of listedIdByKey) {
    if (!listedId) {
      continue
    }
    const storedIds = pending.get(key)
    if (!storedIds) {
      continue
    }
    const staleIds = storedIds.filter((id) => id !== listedId)
    if (staleIds.length === 1 && !progress.refusedIds.has(staleIds[0])) {
      if (store.adoptWorktreeIdentity!(hostWorktreeTargetForRepo(staleIds[0], repo), listedId)) {
        adopted = true
      } else {
        progress.refusedIds.add(staleIds[0])
      }
    }
    // This identity key has either adopted, been refused, or matched already; never rescan it.
    pending.delete(key)
  }
  return adopted
}

/** Re-key metadata saved under another spelling of a listed path: Unicode variants on macOS and
 *  backslash drive paths from WSL Git listings on Windows. Returns whether anything moved. */
export function adoptUnicodeVariantWorktreeMeta(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  options: { oneTarget?: true } = {}
): boolean {
  const progress = adoptionProgress(store)
  let separators = false
  if (options.oneTarget) {
    if (
      !progress.checkedSeparatorsRepoIds.has(repo.id) &&
      gitWorktrees.some((row) => /^[A-Za-z]:[\\/]/.test(row.path))
    ) {
      separators = adoptWindowsSeparatorWorktreeMeta(store, repo, gitWorktrees, false)
      if (!Object.keys(readAllWorktreeMetaForRepo(store, repo)).some((id) => id.includes('\\'))) {
        progress.checkedSeparatorsRepoIds.add(repo.id)
      }
    }
  } else {
    separators = adoptWindowsSeparatorWorktreeMeta(store, repo, gitWorktrees)
    progress.checkedSeparatorsRepoIds.add(repo.id)
  }
  return adoptUnicodeSpellings(store, repo, gitWorktrees, options) || separators
}

/** Pre-#51828 NFD keys (#51798). Adopts a time-bounded batch per turn across all repos listed in
 *  it; later turns finish the rest. */
function adoptUnicodeSpellings(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  options: { oneTarget?: true } = {}
): boolean {
  // Unicode spellings are one folder only on local macOS; never apply that to remote hosts.
  if (
    !store.adoptWorktreeIdentity ||
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    process.platform !== 'darwin'
  ) {
    return false
  }
  const progress = adoptionProgress(store)
  if (options.oneTarget) {
    return adoptOneTargetUnicodeVariantWorktreeMeta(store, repo, gitWorktrees, progress)
  }
  if (progress.checkedRepoIds.has(repo.id)) {
    return false
  }
  // An ASCII path has no other Unicode spelling.
  if (gitWorktrees.every((row) => isAscii(row.path))) {
    progress.checkedRepoIds.add(repo.id)
    return false
  }
  const start = performance.now()
  const turn = turnBudget(progress, start)
  // Once this turn's budget is spent, later repos wait for the next turn without being marked checked.
  if (start > turn.deadline) {
    return false
  }
  // Identity key -> listed id; null when Git lists two spellings of one path.
  const listedIdByKey = new Map<string, string | null>()
  for (const row of gitWorktrees) {
    const listedId = composeWorktreeId(repo.id, row.path)
    const key = worktreeIdentityKey(listedId)
    listedIdByKey.set(key, listedIdByKey.has(key) ? null : listedId)
  }
  // Listed id -> the one stale id spelled differently; null when several are.
  const staleIdByListedId = new Map<string, string | null>()
  for (const id of Object.keys(readAllWorktreeMetaForRepo(store, repo))) {
    const listedId = listedIdByKey.get(worktreeIdentityKey(id))
    if (listedId && listedId !== id) {
      staleIdByListedId.set(listedId, staleIdByListedId.has(listedId) ? null : id)
    }
  }
  const pending = progress.pendingNonAsciiMetaByRepo.get(repo.id)
  let adopted = false
  for (const [listedId, staleId] of staleIdByListedId) {
    if (!staleId || progress.refusedIds.has(staleId)) {
      continue
    }
    const attemptStart = performance.now()
    // Always attempt one per turn so a slow move still progresses; otherwise stop before the next overruns.
    if (turn.attempted && attemptStart + turn.slowestMs > turn.deadline) {
      return adopted
    }
    turn.attempted = true
    if (store.adoptWorktreeIdentity(hostWorktreeTargetForRepo(staleId, repo), listedId)) {
      adopted = true
      pending?.delete(worktreeIdentityKey(listedId))
    } else {
      progress.refusedIds.add(staleId)
    }
    turn.slowestMs = Math.max(turn.slowestMs, performance.now() - attemptStart)
  }
  progress.checkedRepoIds.add(repo.id)
  return adopted
}
