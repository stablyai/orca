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
  // Repos with nothing adoptable left; later listings skip them.
  checkedRepoIds: Set<string>
  // Single targets already checked before their repo's fleet check completed; dropped once checkedRepoIds covers the repo.
  checkedTargetIdsByRepo: Map<string, Set<string>>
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
      checkedTargetIdsByRepo: new Map(),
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

/** Re-key metadata saved under another Unicode spelling of a listed path (pre-#51828 NFD keys, #51798).
 *  Adopts a time-bounded batch per turn across all repos listed in it; later turns finish the rest. */
export function adoptUnicodeVariantWorktreeMeta(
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
  if (progress.checkedRepoIds.has(repo.id)) {
    return false
  }
  const checkedTargets = options.oneTarget
    ? progress.checkedTargetIdsByRepo.get(repo.id)
    : undefined
  const rows = options.oneTarget
    ? gitWorktrees.filter(
        (row) => !isAscii(row.path) && !checkedTargets?.has(composeWorktreeId(repo.id, row.path))
      )
    : gitWorktrees
  // An ASCII path (or an already-checked single target) has no remaining Unicode variant to adopt.
  if (rows.length === 0 || (!options.oneTarget && rows.every((row) => isAscii(row.path)))) {
    if (!options.oneTarget) {
      progress.checkedRepoIds.add(repo.id)
      progress.checkedTargetIdsByRepo.delete(repo.id)
    }
    return false
  }
  const start = performance.now()
  // Scoped target checks bypass the fleet turn budget so budget exhaustion never drops saved retention policy.
  const turn = options.oneTarget ? undefined : turnBudget(progress, start)
  // Once this turn's budget is spent, later repos wait for the next turn without being marked checked.
  if (turn && start > turn.deadline) {
    return false
  }
  // Identity key -> listed id; null when Git lists two spellings of one path.
  const listedIdByKey = new Map<string, string | null>()
  for (const row of rows) {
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
  let adopted = false
  for (const [listedId, staleId] of staleIdByListedId) {
    if (!staleId || progress.refusedIds.has(staleId)) {
      continue
    }
    const attemptStart = performance.now()
    // Always attempt one per turn so a slow move still progresses; otherwise stop before the next overruns.
    if (turn?.attempted && attemptStart + turn.slowestMs > turn.deadline) {
      return adopted
    }
    if (turn) {
      turn.attempted = true
    }
    if (store.adoptWorktreeIdentity(hostWorktreeTargetForRepo(staleId, repo), listedId)) {
      adopted = true
    } else {
      progress.refusedIds.add(staleId)
    }
    if (turn) {
      turn.slowestMs = Math.max(turn.slowestMs, performance.now() - attemptStart)
    }
  }
  if (options.oneTarget) {
    let seen = progress.checkedTargetIdsByRepo.get(repo.id)
    if (!seen) {
      seen = new Set()
      progress.checkedTargetIdsByRepo.set(repo.id, seen)
    }
    for (const row of rows) {
      seen.add(composeWorktreeId(repo.id, row.path))
    }
  } else {
    progress.checkedRepoIds.add(repo.id)
    progress.checkedTargetIdsByRepo.delete(repo.id)
  }
  return adopted
}
