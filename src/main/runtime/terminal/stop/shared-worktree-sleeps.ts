import type { LaunchHostRepo } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { WorktreeTerminalSleep } from './worktree-terminal-sleep'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { HostScopedWorktreeKey } from '#shared/worktree/host-qualified-identity'
import type { RuntimeWorktreeTerminalSleepResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { ChatWorkerRelease, PtyList } from '../records/runtime-terminal-state-records'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { WORKSPACE_REPLACED_ERROR } from '#shared/workspace/lifecycle/workspace-sleep'
import { resolveSleepScope } from './worktree-terminal-sleep-key'

export type SharedWorktreeSleepsHost = {
  getRepos(): readonly LaunchHostRepo[]
  resolveWorkspaceSelector(
    selector: string,
    options?: { requiredHostId?: ExecutionHostId }
  ): Promise<ResolvedWorktree>
}
/** Joins concurrent sleep requests for one host's copy of a worktree. */
export class SharedWorktreeSleeps {
  // Concurrent clients share one teardown per host + workspace, never bare workspace id.
  private readonly inFlight = new Map<
    HostScopedWorktreeKey,
    Promise<RuntimeWorktreeTerminalSleepResult>
  >()

  constructor(
    private readonly host: SharedWorktreeSleepsHost,
    private readonly terminalSleep: WorktreeTerminalSleep
  ) {}

  /** With `soleLivePtyId`, stops nothing unless that PTY is the worktree's only live terminal.
   *  `list`: whose terminals (the host list's by default). `hostId`: which same-id copy.
   *  `instanceId`: the only checkout it may stop. */
  async sleep(
    worktreeSelector: string,
    options: {
      soleLivePtyId?: string
      workerRelease?: ChatWorkerRelease
      list?: PtyList
      hostId?: ExecutionHostId
      instanceId?: string
    } = {}
  ): Promise<RuntimeWorktreeTerminalSleepResult> {
    const worktree = await this.host.resolveWorkspaceSelector(worktreeSelector, {
      requiredHostId: options.hostId
    })
    if (options.instanceId && worktree.instanceId && options.instanceId !== worktree.instanceId) {
      throw new Error(WORKSPACE_REPLACED_ERROR)
    }
    const scope = resolveSleepScope(this.host.getRepos(), worktree, options.list)
    const existing = this.inFlight.get(scope.key)
    if (existing) {
      return await existing
    }
    if (options.soleLivePtyId || options.workerRelease) {
      // Why not shared: a full sleep joining this one would get back a sleep that stopped nothing.
      return await this.terminalSleep.sleep(worktree, scope, options)
    }

    const sleeping = this.terminalSleep.sleep(worktree, scope)
    this.inFlight.set(scope.key, sleeping)
    try {
      return await sleeping
    } finally {
      if (this.inFlight.get(scope.key) === sleeping) {
        this.inFlight.delete(scope.key)
      }
    }
  }
}
