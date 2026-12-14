import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'

/** The distro the host gives a chat moved into this worktree, read from its project's runtime as
 *  the host's Git options read it (not its path). Undefined: the runtime needs repair, so the host
 *  cannot place the chat there. */
export function worktreeMoveWslDistro(
  runtimeInputs: Pick<AppState, 'projects' | 'settings'>,
  worktreeId: string
): string | null | undefined {
  const {
    activeRepoId,
    activeWorktreeId,
    repos,
    worktreesByRepo,
    folderWorkspaces,
    projectGroups
  } = useAppStore.getState()
  const runtime = getLocalProjectExecutionRuntimeContext(
    {
      activeRepoId,
      activeWorktreeId,
      repos,
      worktreesByRepo,
      folderWorkspaces,
      projectGroups,
      ...runtimeInputs
    },
    worktreeId,
    undefined,
    getCachedLocalProjectRuntimeWslContext()
  )
  if (!runtime) {
    return null
  }
  if (runtime.status === 'repair-required') {
    return undefined
  }
  return runtime.runtime.kind === 'wsl' && runtime.runtime.git !== 'windows-host'
    ? runtime.runtime.distro
    : null
}
