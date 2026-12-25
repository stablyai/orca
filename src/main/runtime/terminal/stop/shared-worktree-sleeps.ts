import type { LaunchHostRepo } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { WorktreeTerminalSleep } from './worktree-terminal-sleep'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { HostScopedWorktreeKey } from '#shared/worktree/host-qualified-identity'
import type { RuntimeWorktreeTerminalSleepResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { PtyList } from '../records/runtime-terminal-state-records'
import { resolveSleepScope, type WorktreeTerminalSleepOptions } from './worktree-terminal-sleep-key'

export type SharedWorktreeSleepsHost = {
  getRepos(): readonly LaunchHostRepo[]
  resolveWorkspaceSelector(selector: string): Promise<ResolvedWorktree>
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
    private readonly terminalSleep: Pick<WorktreeTerminalSleep, 'sleep'>
  ) {}

  /** `list`: whose terminals (the host list's by default). */
  async sleep(
    worktreeSelector: string,
    options: WorktreeTerminalSleepOptions & { list?: PtyList } = {}
  ): Promise<RuntimeWorktreeTerminalSleepResult> {
    const worktree = await this.host.resolveWorkspaceSelector(worktreeSelector)
    const scope = resolveSleepScope(this.host.getRepos(), worktree, options.list)
    if (options.soleLivePtyId || options.stillWanted || options.workerRelease) {
      // Why not shared either way: a full sleep would get back one that stopped nothing, and a
      // guarded one would get back a full sleep that never asked its guard.
      return await this.terminalSleep.sleep(worktree, scope, options)
    }
    const existing = this.inFlight.get(scope.key)
    if (existing) {
      return await existing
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
