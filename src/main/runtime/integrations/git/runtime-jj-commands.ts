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
  type RuntimeGitCommandHost
} from './runtime-git-command-target'

const WSL_UNSUPPORTED: JjWorkspaceState = { kind: 'unverified', reason: 'unsupported-host' }

export class RuntimeJjCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  /** Null for a WSL checkout: jj is not run inside WSL yet, so its files are never touched. */
  private async request(
    worktreeSelector: string,
    signal: AbortSignal | undefined
  ): Promise<{ path: string; options: JjWorkspaceRequestOptions } | null> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    const { wslDistro } = localGitOptionsForTarget(target)
    if (wslDistro || isWslUncPath(target.worktree.path)) {
      return null
    }
    return {
      path: target.worktree.path,
      options: { gitExec: gitExecFileAsync, signal }
    }
  }

  async getRuntimeJjWorkspaceState(
    worktreeSelector: string,
    signal?: AbortSignal
  ): Promise<JjWorkspaceState> {
    const request = await this.request(worktreeSelector, signal)
    return request ? readJjWorkspaceState(request.path, request.options) : WSL_UNSUPPORTED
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
    return request
      ? refreshJjWorkspace(request.path, { ...request.options, mayWrite })
      : WSL_UNSUPPORTED
  }
}
