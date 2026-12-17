import type {
  WorkspacePortHostKillRequest,
  WorkspacePortHostScanResult,
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../../../shared/workspace/ports/workspace-ports'
import {
  filterWorkspacePortProbes,
  killWorkspacePort,
  scanWorkspacePortProbes
} from '../../../ports/workspace-port-ownership'
import {
  killWorkspacePortOnExecutionHost,
  scanWorkspacePortsOnExecutionHost,
  type WorkspacePortExecutionHostDeps
} from '../../../ports/workspace-port-execution-host'
import { resolveWorktreeHostRouting } from '../catalog/worktree-launch-host-repo'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { RuntimeWorkspaceSleepOperations } from '../sleep/runtime-workspace-sleep-operations'
export abstract class RuntimeWorkspacePortOperations extends RuntimeWorkspaceSleepOperations {
  async scanWorkspacePorts(repoId?: string, background = false): Promise<WorkspacePortScanResult> {
    return scanWorkspacePortProbes(() => this.getWorkspacePortProbes(repoId), {
      background,
      repoId
    })
  }

  async killWorkspacePort(args: WorkspacePortKillRequest): Promise<WorkspacePortKillResult> {
    return killWorkspacePort(this.requireStore(), args, () =>
      this.getWorkspacePortProbes(args.repoId)
    )
  }

  // Why the workspace, not a client-named host: this server resolves where the workspace runs.
  async scanWorkspacePortsOnHost(worktreeSelector: string): Promise<WorkspacePortHostScanResult> {
    const { executionHostId } = await this.resolveRuntimeFileTarget(worktreeSelector)
    return scanWorkspacePortsOnExecutionHost(executionHostId, this.getWorkspacePortHostDeps())
  }

  async killWorkspacePortOnHost(
    args: WorkspacePortHostKillRequest
  ): Promise<WorkspacePortKillResult> {
    const { executionHostId } = await this.resolveRuntimeFileTarget(args.worktree)
    return killWorkspacePortOnExecutionHost(executionHostId, args, {
      ...this.getWorkspacePortHostDeps(),
      store: this.requireStore()
    })
  }

  protected getWorkspacePortHostDeps(): WorkspacePortExecutionHostDeps {
    return {
      getLocalProbes: () => this.getWorkspacePortProbes()
    }
  }

  // Authorize RPC port probes from host-owned workspace paths, never client-supplied paths.
  protected async getWorkspacePortProbes(repoId?: string): Promise<WorkspacePortProbe[]> {
    const worktrees = await this.listResolvedWorktrees()
    const repos = this.requireStore().getRepos()
    const lookup = createRepoRowExecutionHostLookup(repos)
    return filterWorkspacePortProbes(
      worktrees.map((worktree) => {
        // Resolve executionHostId too: remote SSH paths must never authorize local listeners.
        const routing = resolveWorktreeHostRouting(repos, worktree, lookup)
        return {
          id: worktree.id,
          hostId: worktree.hostId,
          instanceId: worktree.instanceId,
          repoId: worktree.repoId,
          displayName: worktree.displayName,
          path: worktree.git.path,
          runsHere:
            routing.kind === 'resolved' &&
            routing.hostId === LOCAL_EXECUTION_HOST_ID &&
            routing.repo !== null &&
            isRepoOnCatalogHost(routing.repo)
        }
      }),
      repoId
    )
  }
}
