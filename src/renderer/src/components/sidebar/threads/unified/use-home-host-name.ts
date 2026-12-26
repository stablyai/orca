import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { isThreadHomeWorktree } from '../../../../../../shared/folder-workspaces/thread-home-worktree'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** The other computer a row without a project is on, named under the same rule as on its card. */
export function useHomeHostName(worktree: Worktree, namesHomeHosts: boolean): string | null {
  const hostId = getWorktreeExecutionHostId(worktree, undefined)
  return useAppStoreFieldsWhen(
    namesHomeHosts && hostId !== LOCAL_EXECUTION_HOST_ID && isThreadHomeWorktree(worktree),
    EXECUTION_HOST_LABEL_FIELDS,
    (state) => selectExecutionHostDisplayLabel(state, hostId),
    null
  )
}
