import type { LaunchHostRepo } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { WorktreeTerminalSleep } from './worktree-terminal-sleep'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { HostScopedWorktreeKey } from '#shared/worktree/host-qualified-identity'
import type { RuntimeWorktreeTerminalSleepResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { PtyList } from '../records/runtime-terminal-state-records'
import { resolveSleepScope, type WorktreeTerminalSleepOptions } from './worktree-terminal-sleep-key'
import { isWorkspaceSelectorNotFound } from '../../workspaces/catalog/workspace-selector-candidates'

export type SharedWorktreeSleepsHost = {
  getRepos(): readonly LaunchHostRepo[]
  resolveWorkspaceSelector(selector: string): Promise<ResolvedWorktree>
  /** The saved row of a workspace only this computer can own, read without Git; null while it is being created. */
  savedLocalWorktree(worktreeId: string): ResolvedWorktree | null
}

type SharedSleepOptions = WorktreeTerminalSleepOptions & {
  list?: PtyList
  /** A project move's: a workspace the lookup misses sleeps by its saved id. */
  savedIfUnlisted?: boolean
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
    options: SharedSleepOptions = {}
  ): Promise<RuntimeWorktreeTerminalSleepResult> {
    let worktree: ResolvedWorktree
    try {
      worktree = await this.host.resolveWorkspaceSelector(worktreeSelector)
    } catch (error) {
      const saved =
        options.savedIfUnlisted && isWorkspaceSelectorNotFound(error)
          ? this.host.savedLocalWorktree(worktreeSelector.replace(/^id:/, ''))
          : null
      if (!saved) {
        throw error
      }
      const slept = await this.sleepResolved(saved, options).catch((cause: unknown) => {
        console.warn('[worktree-sleep] A workspace the lookup missed did not sleep:', cause)
        return null
      })
      // Unproven, it stays "not found", for the move to judge as before.
      if (slept?.postStopVerified !== true) {
        throw error
      }
      console.info('[worktree-sleep] Slept a workspace the lookup missed by its saved id')
      return slept
    }
    return this.sleepResolved(worktree, options)
  }

  private async sleepResolved(
    worktree: ResolvedWorktree,
    options: SharedSleepOptions
  ): Promise<RuntimeWorktreeTerminalSleepResult> {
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
