import type { JjRefreshResult, JjWorkspaceState } from '../../../../shared/jj/jj-workspace-state'
import { jjWritesEnabled } from '../../../jj/jj-write-authorization'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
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

export class RuntimeJjCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  private async request(
    worktreeSelector: string,
    signal: AbortSignal | undefined
  ): Promise<{ path: string; options: JjWorkspaceRequestOptions }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    return {
      path: target.worktree.path,
      options: {
        gitExec: gitExecFileAsync,
        wslDistro: localGitOptionsForTarget(target).wslDistro,
        signal
      }
    }
  }

  async getRuntimeJjWorkspaceState(
    worktreeSelector: string,
    signal?: AbortSignal
  ): Promise<JjWorkspaceState> {
    const { path, options } = await this.request(worktreeSelector, signal)
    return readJjWorkspaceState(path, options)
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
    const { path, options } = await this.request(worktreeSelector, signal)
    return refreshJjWorkspace(path, { ...options, mayWrite })
  }
}
