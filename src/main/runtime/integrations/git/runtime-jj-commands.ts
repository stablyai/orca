import type { JjRefreshResult, JjWorkspaceState } from '#shared/jj/jj-workspace-state'
import { jjWritesEnabled } from '../../../jj/jj-write-authorization'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  readJjWorkspaceState,
  refreshJjWorkspace,
  type JjWorkspaceRequestOptions
} from '../../../jj/jj-workspace-state-read'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute,
  type RuntimeGitCommandHost,
  type RuntimeGitTarget
} from './runtime-git-command-target'

const WSL_UNSUPPORTED: JjWorkspaceState = { kind: 'unverified', reason: 'unsupported-host' }

function runsInWsl(target: RuntimeGitTarget): boolean {
  return Boolean(localGitOptionsForTarget(target).wslDistro) || isWslUncPath(target.worktree.path)
}

/** Same host, workspace, path and, when Orca recorded one, the same instance of that workspace. */
function sameWorkspace(selected: RuntimeGitTarget, now: RuntimeGitTarget): boolean {
  return (
    now.executionHostId === selected.executionHostId &&
    now.worktree.id === selected.worktree.id &&
    now.worktree.path === selected.worktree.path &&
    (selected.worktree.instanceId === undefined ||
      now.worktree.instanceId === selected.worktree.instanceId) &&
    !runsInWsl(now)
  )
}

export class RuntimeJjCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  /** Null for a WSL checkout: jj is not run inside WSL yet, so its files are never touched. */
  private async request(
    worktreeSelector: string,
    signal: AbortSignal | undefined
  ): Promise<{ target: RuntimeGitTarget; options: JjWorkspaceRequestOptions } | null> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    return runsInWsl(target) ? null : { target, options: { gitExec: gitExecFileAsync, signal } }
  }

  async getRuntimeJjWorkspaceState(
    worktreeSelector: string,
    signal?: AbortSignal
  ): Promise<JjWorkspaceState> {
    const request = await this.request(worktreeSelector, signal)
    return request
      ? readJjWorkspaceState(request.target.worktree.path, request.options)
      : WSL_UNSUPPORTED
  }

  /** Writes to the jj repo; only for an explicit user refresh, and only if this host allows jj writes. */
  async refreshRuntimeJjWorkspace(
    worktreeSelector: string,
    signal?: AbortSignal
  ): Promise<JjRefreshResult> {
    const mayWrite = (): boolean => jjWritesEnabled(() => this.host.getJjSettings?.())
    // Refused before resolving the workspace, so a refusal does no workspace work at all; asked
    // again just before jj writes.
    if (!mayWrite()) {
      return { kind: 'writes-disabled' }
    }
    const request = await this.request(worktreeSelector, signal)
    if (!request) {
      return WSL_UNSUPPORTED
    }
    const { target } = request
    // A queued Refresh writes later; by then Orca must still have the workspace this caller picked.
    const stillSelected = async (): Promise<boolean> => {
      try {
        return sameWorkspace(target, await this.host.resolveRuntimeGitTarget(worktreeSelector))
      } catch {
        return false
      }
    }
    return refreshJjWorkspace(target.worktree.path, {
      ...request.options,
      mayWrite,
      stillSelected
    })
  }
}
