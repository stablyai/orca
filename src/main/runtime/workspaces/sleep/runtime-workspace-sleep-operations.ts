import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { OrcaRuntimeWithRestoreStructuredAgentSessionTabsOnce } from '../../session-tabs/chat/structured-session-tab-restoration'
import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  WorkspaceSleepNotice,
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WorkspaceSleepCoordinator } from './workspace-sleep-runtime'
import {
  WorkspaceDeferredSelfSleep,
  type DeferredSelfSleepCaller
} from './workspace-deferred-self-sleep'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'
import type { RecipeVmOpening, RecipeVmState } from './recipe-vm-operations'
import { dropStrandedSleepRecord } from '../../terminal/stop/worktree-sleep-resume-records'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { EphemeralVmRuntimeRecord } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import {
  deleteLostContact,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../lifecycle/workspace-lifecycle-commands'
import { getRuntimeWorktreeRemovalOptionsKey } from '../catalog/runtime-worktree-selection'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type {
  RecipeWorkspaceRemoval,
  RecipeWorkspaceRemoveParams
} from '../../../ephemeral-vm/workspace-removal'
import type { RecipeEnvironmentDescription } from '../../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
/** Desktop-only wiring: removal of a workspace whose recipe environment this host provisioned. */
export type RecipeWorkspaceRemovalHooks = {
  owns: (params: RecipeWorkspaceRemoveParams) => boolean
  remove: (params: RecipeWorkspaceRemoveParams) => Promise<RecipeWorkspaceRemoval>
  describe: (hostId: string) => ReadonlyMap<string, RecipeEnvironmentDescription>
}

export abstract class RuntimeWorkspaceSleepOperations extends OrcaRuntimeWithRestoreStructuredAgentSessionTabsOnce {
  // Switch point: only a build where main produces the sidebar's inputs queues lifecycle commands.
  readonly workspaceLifecycle = ORCA_SIDEBAR_INPUTS_IS_MAIN ? new WorkspaceLifecycleQueue() : null
  private recipeWorkspaceRemoval: RecipeWorkspaceRemovalHooks | null = null

  setRecipeWorkspaceRemoval(hooks: RecipeWorkspaceRemovalHooks): void {
    this.recipeWorkspaceRemoval = hooks
  }

  /** Throws when several recipe records claim the workspace, so nothing is destroyed on a guess. */
  ownsRecipeWorkspaceRemoval(params: RecipeWorkspaceRemoveParams): boolean {
    return this.recipeWorkspaceRemoval?.owns(params) ?? false
  }

  removeRecipeWorkspace(params: RecipeWorkspaceRemoveParams): Promise<RecipeWorkspaceRemoval> {
    if (!this.recipeWorkspaceRemoval) {
      throw new Error('This Orca host cannot remove recipe workspaces.')
    }
    return this.recipeWorkspaceRemoval.remove(params)
  }

  /** The recipe environments a phone's delete sheet names, by workspace id, for one host. */
  describeRecipeWorkspaceEnvironments(
    hostId: string
  ): ReadonlyMap<string, RecipeEnvironmentDescription> {
    return this.recipeWorkspaceRemoval?.describe(hostId) ?? new Map()
  }

  abstract sleepTerminalsForWorktree(
    worktreeSelector: string
  ): Promise<RuntimeWorktreeTerminalSleepResult>

  private workspaceSleepCoordinator: WorkspaceSleepCoordinator | null = null
  private deferredSelfSleepCoordinator: WorkspaceDeferredSelfSleep | null = null

  private get workspaceSleep(): WorkspaceSleepCoordinator {
    this.workspaceSleepCoordinator ??= new WorkspaceSleepCoordinator(this)
    return this.workspaceSleepCoordinator
  }

  private get deferredSelfSleep(): WorkspaceDeferredSelfSleep {
    this.deferredSelfSleepCoordinator ??= new WorkspaceDeferredSelfSleep({
      getStructuredHost: getStructuredAgentSessionHost,
      agentTransitions: (
        this as {
          agentTransitions?: Pick<AgentTransitionDetector, 'subscribe'> &
            Partial<Pick<AgentTransitionDetector, 'phaseOf'>>
        }
      ).agentTransitions,
      sleepWorktree: (worktreeId, opts) => {
        const admission = opts.force
          ? opts.admitDeferred
            ? { admitWorkspace: opts.admitDeferred }
            : {}
          : this.workspaceSleepAdmission(worktreeId, opts.excludeSessionId, opts.admitDeferred)
        return this.workspaceSleep.sleepOwnWorktree(worktreeId, {
          replyOnAcceptance: false,
          markChatsAsleep: opts.markChatsAsleep,
          ...admission
        })
      }
    })
    return this.deferredSelfSleepCoordinator
  }

  /** Sleeps workspaces on their own hosts, each through its lifecycle queue; the window follows.
   *  `admit` gets the last word on each of this host's chats, in its session lane. */
  sleepWorkspaces(
    request: WorkspaceSleepRequest,
    admit?: WorkspaceChatStopAdmission
  ): Promise<WorkspaceSleepOutcome[]> {
    for (const { worktreeId } of request.targets) {
      this.deferredSelfSleepCoordinator?.cancel(worktreeId)
    }
    return this.workspaceSleep.sleep(request, admit)
  }

  /** The window or a phone opened the workspace: a sleep still running leaves its VM up. */
  noteWorkspaceReopened(worktreeId: string): void {
    this.workspaceSleep.noteReopened(worktreeId)
  }

  /** The wake records this host keeps for one of its workspaces. */
  wakeRecordsForWorktree(worktreeId: string): SleepingAgentSessionRecord[] {
    const session = this.store?.getWorkspaceSession?.(
      this.getWorkspaceSessionHostIdForWorktree(worktreeId)
    )
    return Object.values(session?.sleepingAgentSessionsByPaneKey ?? {}).filter(
      (record) => record.worktreeId === worktreeId
    )
  }

  /** The tabs the window last saved for one of this host's workspaces, desktop-only ones included. */
  savedTabsForWorktree(worktreeId: string): readonly Tab[] {
    const session = this.store?.getWorkspaceSession?.(
      this.getWorkspaceSessionHostIdForWorktree(worktreeId)
    )
    return session?.unifiedTabs?.[worktreeId] ?? []
  }

  private findWorkingWorkspaceAgents(worktreeId: string, excludeSessionId?: string): string[] {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return []
    }
    const working: string[] = []
    for (const record of host.deps.store.listConversations()) {
      if (
        !worktreeIdsEqual(record.location.workspaceId, worktreeId) ||
        record.sessionId === excludeSessionId
      ) {
        continue
      }
      if (host.readStatusSummary(record.sessionId)?.status === 'working') {
        const label =
          record.conversationName?.trim() || `${record.provider || 'Agent'} (${record.sessionId})`
        working.push(label)
      }
    }
    return working
  }

  private workingAgentsRefusal(worktreeId: string, excludeSessionId?: string): string | null {
    const workingAgents = this.findWorkingWorkspaceAgents(worktreeId, excludeSessionId)
    if (workingAgents.length === 0) {
      return null
    }
    return `Cannot sleep workspace ${worktreeId} while another agent is still working: ${workingAgents.join(', ')}. Wait for it to finish, or pass --force to sleep anyway.`
  }

  private workspaceSleepAdmission(
    worktreeId: string,
    excludeSessionId?: string,
    admitDeferred?: () => string | null
  ): { admit: WorkspaceChatStopAdmission; admitWorkspace: () => string | null } {
    return {
      admitWorkspace: () =>
        admitDeferred?.() ?? this.workingAgentsRefusal(worktreeId, excludeSessionId),
      admit: (sessionId, work) =>
        (excludeSessionId !== undefined && sessionId === excludeSessionId) || work.state !== 'busy'
    }
  }

  /** `worktree.sleep` from a phone or the CLI: this host's own workspace, its chats included. */
  async sleepManagedWorktree(
    worktreeSelector: string,
    opts: {
      replyOnAcceptance?: boolean
      markChatsAsleep?: boolean
      afterCallerTurn?: DeferredSelfSleepCaller
      force?: boolean
    } = {}
  ): Promise<
    { worktreeId: string; scheduled?: 'after_turn' | 'immediate' } & Partial<WorkspaceSleepOutcome>
  > {
    const worktree = await this.resolveWorkspaceSelector(worktreeSelector)
    const callerSessionId =
      opts.afterCallerTurn?.kind === 'chat' || opts.afterCallerTurn?.kind === 'immediate'
        ? opts.afterCallerTurn.sessionId
        : undefined
    if (!opts.force && !opts.replyOnAcceptance) {
      const refusal = this.workingAgentsRefusal(worktree.id, callerSessionId)
      if (refusal) {
        throw Object.assign(new Error(refusal), { code: 'workspace_busy' })
      }
    }
    if (opts.afterCallerTurn) {
      const scheduled = this.deferredSelfSleep.schedule(worktree.id, opts.afterCallerTurn, {
        markChatsAsleep: opts.markChatsAsleep !== false,
        force: opts.force === true
      })
      return { worktreeId: worktree.id, scheduled }
    }
    this.deferredSelfSleepCoordinator?.cancel(worktree.id)
    return this.workspaceSleep.sleepOwnWorktree(worktree.id, {
      ...opts,
      ...(!opts.force && !opts.replyOnAcceptance
        ? this.workspaceSleepAdmission(worktree.id, callerSessionId)
        : {})
    })
  }

  /** A phone's wake, queued: it waits out a sleep still running, and a delete cancels it. Never rejects. */
  protected queueSleepingAgentWake(worktreeId: string): Promise<void> {
    this.deferredSelfSleepCoordinator?.cancel(worktreeId)
    return this.workspaceSleep
      .wake(worktreeId)
      .catch((error: unknown) => console.warn('[runtime] sleeping agent wake failed', error))
  }

  /** Opening a workspace wakes its recipe VM, if this host holds one; resolves with the VM's record. */
  wakeWorkspaceVm(worktreeId: string): Promise<EphemeralVmRuntimeRecord | null> {
    this.deferredSelfSleepCoordinator?.cancel(worktreeId)
    return this.workspaceSleep.wakeVm(worktreeId)
  }

  /** Removes a workspace whose recipe VM this host provisioned. It is a lifecycle delete, so it
   *  cancels queued sleeps and waits for a running one; `destroyVm` then orders the VM's destroy
   *  behind any wake or suspend still running. */
  removeRecipeWorkspaceVm<T>(
    worktreeId: string,
    hostId: string,
    options: { force: boolean; runHooks: boolean; allowFailedArchiveHook: boolean },
    remove: (destroyVm: <D>(destroy: () => Promise<D>) => Promise<D>) => Promise<T>
  ): Promise<T> {
    const host = parseExecutionHostId(hostId)
    if (!host) {
      throw new Error('Recipe workspace removal needs a host-qualified workspace.')
    }
    return runWorkspaceLifecycleCommand(
      this.workspaceLifecycle,
      workspaceLifecycleKey(host.id, worktreeId),
      {
        kind: 'delete',
        lostContact: deleteLostContact,
        run: () => remove((destroy) => this.workspaceSleep.destroyVm(worktreeId, destroy)),
        delete: {
          key: getRuntimeWorktreeRemovalOptionsKey({
            force: options.force,
            runHooks: options.runHooks,
            allowUnverifiedPtyStop: options.force,
            allowFailedArchiveHook: options.allowFailedArchiveHook
          }),
          force: options.force,
          label: worktreeId
        }
      }
    )
  }

  /** The user's Suspend VM, serialised with any wake of the same VM. */
  suspendWorkspaceVm(worktreeId: string): Promise<void> {
    return this.workspaceSleep.suspendVm(worktreeId)
  }

  /** Where this workspace's recipe VM stands for a client about to reach its server. */
  workspaceVmState(worktreeId: string, recordSuspended: boolean): RecipeVmState {
    return this.workspaceSleep.vmState(worktreeId, recordSuspended)
  }

  /** Holds a client's open of this workspace until its recipe VM is up, or a later Sleep wins. */
  holdWorkspaceVmOpen(
    worktreeId: string,
    recordSuspended: boolean,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<RecipeVmOpening> {
    return this.workspaceSleep.holdOpen(worktreeId, recordSuspended, timeoutMs, signal)
  }

  /** The window opened a slept pane; main resumes it and the window attaches. */
  resumeSleptPane(pane: RestoredPane, automatic?: boolean): Promise<boolean> {
    return this.workspaceSleep.resumePane(pane, automatic)
  }

  /** The window reopened a slept agent whose tab is gone in a fresh tab; this record is spent. */
  async retireStrandedSleepRecord(worktreeId: string, paneKey: string): Promise<void> {
    await this.commitWorkspaceSessionEdit(
      this.getWorkspaceSessionHostIdForWorktree(worktreeId),
      (session) => dropStrandedSleepRecord(session, worktreeId, paneKey)
    )
  }

  /** The window resumes only what main does not: panes in tabs whose layout main does not own. */
  wakeWindowHibernatedAgents(worktreeId: string): void {
    const records = this.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey
    if (
      !ORCA_LAYOUT_OWNER_IS_MAIN ||
      Object.values(records ?? {}).some(
        (record) =>
          worktreeIdsEqual(record.worktreeId, worktreeId) &&
          !this.mainHoldsSleptPane(worktreeId, record.paneKey)
      )
    ) {
      this.notifier?.resumeSleepingAgents?.(worktreeId)
    }
  }

  notifyWorkspaceSleep(notice: WorkspaceSleepNotice): void {
    this.notifier?.workspaceSleepChanged?.(notice)
  }
}
