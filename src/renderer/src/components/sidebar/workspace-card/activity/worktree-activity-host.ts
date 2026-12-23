import {
  getWorktreeExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** The host whose agents and state a card shows. A paired server names its copy exactly; two servers can share an `ssh:` host. */
export function getWorktreeActivityHostId(
  worktree: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'>,
  repo: Repo | undefined
): ExecutionHostId {
  const server = worktree.runtimeOwnerEnvironmentId?.trim()
  return server ? toRuntimeExecutionHostId(server) : getWorktreeExecutionHostId(worktree, repo)
}
