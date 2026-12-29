import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getRegisteredSshState } from '../../../ssh/targets/ssh-target-registry'
import { resolveLocalProjectRuntimeForWorktreeId } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import { resolveRuntimeBrowserNetworkExecutionHost } from './runtime-browser-network-execution-host'

/** The host whose network a worktree's pages load through; this computer's when none is named. */
export function browserNetworkHostForWorktree(
  host: RuntimeHost,
  worktree?: { id: string; repoId?: string; hostId?: ExecutionHostId }
): BrowserNetworkExecutionHost | Promise<BrowserNetworkExecutionHost> {
  const repo = worktree?.repoId ? host.requireStore().getRepo(worktree.repoId) : undefined
  const executionHostId = worktree
    ? getWorktreeExecutionHostId(worktree, repo)
    : LOCAL_EXECUTION_HOST_ID
  const parsedHost = parseExecutionHostId(executionHostId)
  return resolveRuntimeBrowserNetworkExecutionHost({
    runtimeId: host.runtimeId,
    runtimeRevision: host.getStartedAt(),
    executionHostId,
    ...(worktree
      ? {
          projectRuntime: resolveLocalProjectRuntimeForWorktreeId(host.requireStore(), worktree.id)
        }
      : {}),
    ...(parsedHost?.kind === 'ssh' ? { sshState: getRegisteredSshState(parsedHost.targetId) } : {})
  })
}
