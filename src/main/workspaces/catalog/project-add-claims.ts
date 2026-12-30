import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'

/** One add, clone, import or setup in progress. */
export type ProjectAdd = symbol

type RowStore = {
  getRepos: () => Repo[]
  addRepo: (repo: Repo) => void
  removeProjectForHost: (repo: Repo, caller: 'automatic') => void
}

type RowClaims = {
  /** The row as the adds last wrote it; project settings may have changed it since. */
  row: Repo
  /** A setup saved it, so it goes when every setup of it failed. */
  provisional: boolean
  /** Somebody was told that this is their project. */
  kept: boolean
  setups: Set<ProjectAdd>
}

const running = new Set<ProjectAdd>()
const claimsByRow = new Map<string, RowClaims>()
const removedRows = new Set<string>()

function rowKey(repo: Repo): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.id}`
}

function claimsOf(repo: Repo): RowClaims {
  const known = claimsByRow.get(rowKey(repo))
  const claims = known ?? { row: repo, provisional: false, kept: false, setups: new Set() }
  claimsByRow.set(rowKey(repo), claims)
  return claims
}

/** Only a running setup can remove a row, so nothing is remembered once the last add ends. */
export async function runProjectAdd<T>(run: (add: ProjectAdd) => Promise<T>): Promise<T> {
  const add = Symbol('project add')
  running.add(add)
  try {
    return await run(add)
  } finally {
    running.delete(add)
    if (running.size === 0) {
      claimsByRow.clear()
      removedRows.clear()
    }
  }
}

/** Another setup may have failed, and removed the row, after this add found it. */
function restoreRemovedRow(store: Pick<RowStore, 'addRepo'>, repo: Repo): boolean {
  const removed = removedRows.delete(rowKey(repo))
  if (removed) {
    store.addRepo(repo)
  }
  return removed
}

/** Call before answering "here is your project": no failing setup removes the row afterwards. */
export function keepProjectRow(store: Pick<RowStore, 'addRepo'>, repo: Repo): void {
  restoreRemovedRow(store, repo)
  claimsOf(repo).kept = true
}

/** A setup uses the row it saved or found until it keeps or releases it. */
export function holdProjectRow(
  store: RowStore,
  repo: Repo,
  saved: boolean,
  setup: ProjectAdd
): void {
  const restored = restoreRemovedRow(store, repo)
  const claims = claimsOf(repo)
  claims.provisional ||= saved || restored
  claims.setups.add(setup)
}

export function noteProjectRowLinked(repo: Repo): void {
  claimsOf(repo).row = repo
}

/** Ends a failed setup's hold. Removes the row, and says so, if setups saved it and nobody uses it. */
export function releaseProjectRow(store: RowStore | null, repo: Repo, setup: ProjectAdd): boolean {
  const { row, provisional, kept, setups } = claimsOf(repo)
  setups.delete(setup)
  const current = store?.getRepos().find((entry) => rowKey(entry) === rowKey(repo))
  if (
    !current ||
    !provisional ||
    kept ||
    setups.size > 0 ||
    current.path !== row.path ||
    current.linkedFolderProjectId !== row.linkedFolderProjectId ||
    current.projectHostSetupMethod !== row.projectHostSetupMethod
  ) {
    return false
  }
  store?.removeProjectForHost(current, 'automatic')
  claimsByRow.delete(rowKey(repo))
  removedRows.add(rowKey(repo))
  return true
}

/** Runs a plain add and keeps the project it answers with. */
export function keepAddedProject<T extends Repo | { repo: Repo } | { error: string }>(
  store: RowStore | null,
  runAdd: () => Promise<T>
): Promise<T> {
  return runProjectAdd(async () => {
    const result = await runAdd()
    const outcome: Repo | { repo: Repo } | { error: string } = result
    if (store && !('error' in outcome)) {
      keepProjectRow(store, 'repo' in outcome ? outcome.repo : outcome)
    }
    return result
  })
}
