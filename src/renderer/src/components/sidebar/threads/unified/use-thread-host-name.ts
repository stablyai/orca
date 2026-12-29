import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'

/** The other computer a row is on. One without a project names it under the same rule as on its card. */
export function useThreadHostName(
  worktree: Worktree,
  repo: Repo | null | undefined,
  namesHomeHosts: boolean
): string | null {
  const hostId = getWorktreeExecutionHostId(worktree, repo ?? undefined)
  return useAppStoreFieldsWhen(
    hostId !== LOCAL_EXECUTION_HOST_ID && (namesHomeHosts || !isThreadHomeWorktree(worktree)),
    EXECUTION_HOST_LABEL_FIELDS,
    (state) => selectExecutionHostDisplayLabel(state, hostId),
    null
  )
}
