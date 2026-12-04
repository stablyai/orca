import type { AppState } from '@/store/types'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { selectRuntimeAwareSshTargetLabel } from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeHostPart,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { wslHostEnvironmentLabel } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { Repo } from '../../../../shared/repository/repo-types'

/** The machine an orca.yaml script runs on, or null when it runs on this machine. */
export function resolveHookExecutionHostName(
  state: AppState,
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'> | undefined,
  hostId?: ExecutionHostId
): string | null {
  const effectiveHostId = hostId ?? (repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID)
  const parsed = parseExecutionHostId(effectiveHostId)
  if (parsed?.kind === 'runtime') {
    const nestedSshId = normalizeHostPart(repo?.connectionId)
    if (nestedSshId) {
      return selectRuntimeAwareSshTargetLabel(state, parsed.environmentId, nestedSshId)
    }
  }
  if (parsed?.kind === 'ssh' || parsed?.kind === 'runtime') {
    return selectExecutionHostDisplayLabel(state, effectiveHostId)
  }

  const wsl = repo?.path ? parseWslUncPath(repo.path) : null
  if (!wsl) {
    return null
  }
  return wslHostEnvironmentLabel(wsl.distro)
}
