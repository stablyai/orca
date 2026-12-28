import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoRowIdentity, isSameRepoRow } from '@/store/repos/repo-host-identity'

/** A Run or Skip answer that stands until its user changes it, for the one project copy it was given on. */
export type KeptSetupChoice = {
  repoId: string
  decision: 'run' | 'skip'
  /** `getRepoRowIdentity`; absent in a draft saved before answers knew their row. */
  rowKey?: string
  /** That draft's host, when it names one. */
  hostId?: ExecutionHostId
}

/** The kept answer if it was given on the selected row; one without a row counts only where a single copy fits. */
export function keptSetupChoiceFor(
  kept: KeptSetupChoice | null,
  repoId: string,
  selectedRepo: Repo | undefined,
  repos: readonly Repo[]
): KeptSetupChoice | null {
  if (kept?.repoId !== repoId) {
    return null
  }
  if (!selectedRepo) {
    // Its computer has not answered yet.
    return kept
  }
  const rowKey = getRepoRowIdentity(selectedRepo)
  if (kept.rowKey) {
    return kept.rowKey === rowKey ? kept : null
  }
  const [copy, ...others] = repos.filter(
    (repo) => repo.id === repoId && (!kept.hostId || getRepoExecutionHostId(repo) === kept.hostId)
  )
  return copy && others.length === 0 && isSameRepoRow(copy, selectedRepo)
    ? { ...kept, rowKey }
    : null
}
