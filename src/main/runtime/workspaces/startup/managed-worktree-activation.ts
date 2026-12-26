import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type { RuntimeWorkspaceNavigation } from './runtime-workspace-navigation'
import {
  navigationTargetsClients,
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '#shared/remote-runtime/session-graph/runtime-navigation'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { phoneWakeReport } from '#shared/workspace/lifecycle/workspace-sleep'
import { worktreeRowTarget } from '../../../persistence/host-qualified-worktree-meta'
import { ownsHostReadMarks } from '../../../bots/team-share/teammate-rules'
import type {
  ManagedWorktreeActivationOptions,
  ManagedWorktreeActivationResult
} from './managed-worktree-activation-contract'

export type ManagedWorktreeActivationHost = {
  /** Throws while the window graph is loading. */
  assertGraphReady(): void
  getStore(): RuntimeStore | null
  resolveWorktree(selector: string): Promise<ResolvedWorktree>
  wakeWorkspaceVm(worktreeId: string): Promise<unknown>
  notifyWorktreesChanged(repoId: string): void
  hasAuthoritativeWindow(): boolean
  /** Fills and republishes the tabs phones show, with an attached window too. */
  refreshPhoneTabs(worktreeId: string): Promise<void>
  queueSleepingAgentWake(worktreeId: string): Promise<void>
  mainHoldsSleptPane(worktreeId: string, paneKey: string): boolean
}

/** Opens a worktree on the host window or the clients a caller named, and wakes what sleeps in it. */
export class ManagedWorktreeActivation {
  constructor(
    private readonly host: ManagedWorktreeActivationHost,
    private readonly navigation: RuntimeWorkspaceNavigation
  ) {}

  async activate(
    worktreeSelector: string,
    opts: ManagedWorktreeActivationOptions
  ): Promise<ManagedWorktreeActivationResult> {
    this.host.assertGraphReady()
    const worktree = await this.host.resolveWorktree(worktreeSelector)
    opts.signal?.throwIfAborted()
    opts.plugin?.assertActive?.()
    const repo = this.host.getStore()?.getRepo(worktree.repoId)
    if (!repo) {
      throw new Error('repo_not_found')
    }
    // A workspace this host runs on a recipe VM (over its SSH target) wakes with its opening;
    // the wake can outlast activation, so it runs on its own and records its failure.
    void this.host
      .wakeWorkspaceVm(worktree.id)
      .catch((error: unknown) => console.warn('[runtime] workspace VM wake failed', error))
    const navigation = resolveRuntimeNavigationTarget({ ...opts, defaultTarget: 'host' })
    const targetsHost = navigationTargetsHost(navigation)
    const targetsClients = navigationTargetsClients(navigation)

    const store = this.host.getStore()
    const target = store ? worktreeRowTarget(store, worktree) : undefined
    if (
      !targetsHost &&
      ownsHostReadMarks(opts.reader) &&
      target &&
      this.host.getStore()?.getWorktreeMetaForHost?.(target.id, target.hostId)?.isUnread
    ) {
      // Mobile/web activation bypasses renderer selection, so main must acknowledge unread state.
      this.host.getStore()?.setWorktreeMeta(target, { isUnread: false })
      this.host.notifyWorktreesChanged(repo.id)
    }

    let sleepingAgentWake: 'requested' | 'unsupported-headless' | 'not-applicable' =
      'not-applicable'
    let hostWindow: ManagedWorktreeActivationResult['hostWindow']
    if (targetsHost || targetsClients) {
      // Inactive renderer-owned panes may need desktop activation to gain PTYs.
      if (targetsHost) {
        const requested = this.navigation.activateOnHost(
          repo.id,
          worktree.id,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            hostId: getRepoExecutionHostId(repo),
            // `orca worktree activate` is an explicit request; a plugin may run on its own.
            ...(opts.plugin ? {} : { openedByUser: true as const }),
            ...(opts.plugin && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
              ? { allowRuntimeEnvironment: true as const }
              : {})
          }
        )
        hostWindow = requested
          ? 'requested'
          : this.host.hasAuthoritativeWindow()
            ? 'unavailable'
            : 'none'
      }
      if (targetsClients) {
        this.navigation.activateOnClients(repo.id, worktree.id, undefined, navigation)
      }
    }
    if (!targetsHost) {
      // Refresh phone surfaces without navigating attached desktops.
      await this.host.refreshPhoneTabs(worktree.id)
      // Why: main resumes a workspace sleep's agents; only a window wakes its own hibernation.
      if (opts.clientKind === 'mobile') {
        // Not awaited: behind a running sleep it would outlast the phone's request timeout.
        const worktreeId = worktree.id
        void this.host.queueSleepingAgentWake(worktreeId)
        // Wake records live in the repo host's partition, including SSH.
        const records = this.host.getStore()?.getWorkspaceSession?.(getRepoExecutionHostId(repo))
        sleepingAgentWake = phoneWakeReport(
          records?.sleepingAgentSessionsByPaneKey,
          worktreeId,
          Boolean(this.host.hasAuthoritativeWindow()),
          (paneKey) => this.host.mainHoldsSleptPane(worktreeId, paneKey)
        )
      }
    }
    return {
      repoId: repo.id,
      worktreeId: worktree.id,
      activated: true,
      sleepingAgentWake,
      ...(hostWindow ? { hostWindow } : {})
    }
  }
}
