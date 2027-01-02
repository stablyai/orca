// A failed setup removes a row only if a setup saved it, nobody was told of it, no other setup
// holds it, and its path, link and setup method are what the setups wrote. Everyone answers with
// the row that keepProjectRow or holdProjectRow returns.
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'

/** One add, clone, import or setup in progress. */
export type ProjectAdd = symbol

type RowStore = {
  getRepos: () => Repo[]
  addRepo: (repo: Repo) => void
  removeProjectForHost: (repo: Repo, caller: 'automatic') => void
}

type WrittenFields = Pick<Repo, 'path' | 'linkedFolderProjectId' | 'projectHostSetupMethod'>

type RowClaims = {
  /** What the adds last wrote; project settings may have changed it since. */
  written: WrittenFields
  /** A setup saved it, so it goes when every setup of it failed. */
  provisional: boolean
  /** Somebody was told that this is their project. */
  kept: boolean
  setups: Set<ProjectAdd>
}

const running = new Set<ProjectAdd>()
const claimsByRow = new Map<string, RowClaims>()
const removedRows = new Set<string>()

/** A Git project and a plain folder at one path are two projects: only the first has a remote to check. */
function isSameProject(left: Repo, right: Repo): boolean {
  return (
    isFolderRepo(left) === isFolderRepo(right) &&
    getRepoExecutionHostId(left) === getRepoExecutionHostId(right) &&
    normalizeRuntimePathForComparison(left.path) === normalizeRuntimePathForComparison(right.path)
  )
}

function writtenFields(repo: Repo, linkedFolderProjectId: string | undefined): WrittenFields {
  const { path, projectHostSetupMethod } = repo
  return { path, projectHostSetupMethod, linkedFolderProjectId }
}

function rowKey(repo: Repo): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.id}`
}

function claimsOf(repo: Repo): RowClaims {
  const known = claimsByRow.get(rowKey(repo))
  const claims = known ?? {
    written: writtenFields(repo, undefined),
    provisional: false,
    kept: false,
    setups: new Set()
  }
  claimsByRow.set(rowKey(repo), claims)
  return claims
}

export function startProjectAdd(): ProjectAdd {
  const add = Symbol('project add')
  running.add(add)
  return add
}

/** Only a running setup can remove a row, so nothing is remembered once the last add ends. */
export function endProjectAdd(add: ProjectAdd): void {
  running.delete(add)
  if (running.size === 0) {
    claimsByRow.clear()
    removedRows.clear()
  }
}

export async function runProjectAdd<T>(run: (add: ProjectAdd) => Promise<T>): Promise<T> {
  const add = startProjectAdd()
  try {
    return await run(add)
  } finally {
    endProjectAdd(add)
  }
}

/**
 * Another setup may have failed, and removed the row, after this add found it. Saves the row again,
 * or finds the one that a later add saved for the same project.
 */
function restoreRemovedRow(
  store: Pick<RowStore, 'getRepos' | 'addRepo'>,
  repo: Repo
): { row: Repo; restored: boolean } {
  if (!removedRows.has(rowKey(repo))) {
    return { row: repo, restored: false }
  }
  const later = store.getRepos().find((entry) => isSameProject(entry, repo))
  if (later) {
    return { row: later, restored: false }
  }
  removedRows.delete(rowKey(repo))
  store.addRepo(repo)
  return { row: repo, restored: true }
}

/** Answer "here is your project" with the returned row: no failing setup removes it afterwards. */
export function keepProjectRow(store: Pick<RowStore, 'getRepos' | 'addRepo'>, repo: Repo): Repo {
  // Without a running setup nothing can remove the row.
  if (running.size === 0) {
    return repo
  }
  const { row } = restoreRemovedRow(store, repo)
  claimsOf(row).kept = true
  return row
}

/** A setup uses the returned row, which it saved or found, until it keeps or releases it. */
export function holdProjectRow(
  store: RowStore,
  repo: Repo,
  saved: boolean,
  setup: ProjectAdd
): Repo {
  const { row, restored } = restoreRemovedRow(store, repo)
  const claims = claimsOf(row)
  claims.provisional ||= (saved && row === repo) || restored
  claims.setups.add(setup)
  return row
}

/** `link` is what the setup itself wrote; any other link on the row came from project settings. */
export function noteProjectRowLinked(repo: Repo, link: string | undefined): void {
  const claims = claimsOf(repo)
  claims.written = writtenFields(repo, link ?? claims.written.linkedFolderProjectId)
}

/** Ends a failed setup's hold. Removes the row, and says so, if setups saved it and nobody uses it. */
export function releaseProjectRow(store: RowStore | null, repo: Repo, setup: ProjectAdd): boolean {
  const { written, provisional, kept, setups } = claimsOf(repo)
  setups.delete(setup)
  const current = store?.getRepos().find((entry) => rowKey(entry) === rowKey(repo))
  if (
    !current ||
    !provisional ||
    kept ||
    setups.size > 0 ||
    current.path !== written.path ||
    current.linkedFolderProjectId !== written.linkedFolderProjectId ||
    current.projectHostSetupMethod !== written.projectHostSetupMethod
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
    if (!store || 'error' in outcome) {
      return result
    }
    const answered = 'repo' in outcome ? outcome.repo : outcome
    const kept = keepProjectRow(store, answered)
    if (kept === answered) {
      return result
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same shape as the result, with another project row in it.
    return ('repo' in outcome ? { ...outcome, repo: kept } : kept) as T
  })
}
