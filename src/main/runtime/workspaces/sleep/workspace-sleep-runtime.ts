import type { ChatWorkerRelease } from '../../terminal/records/runtime-terminal-state-records'
import {
  holdOpenUntilUp,
  pendingVmWake,
  trackPendingVmOperation,
  vmStateOf,
  WorkspaceSleepRequests,
  type RecipeVmOpening,
  type RecipeVmState,
  type VmOperation
} from './recipe-vm-operations'
import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { ChatHostRuntime } from '../../session-tabs/chat/structured-chat-host-contract'
import type { TerminalStops } from '../../terminal/stop/terminal-stops-contract'
import type { EphemeralVmRuntimeRecord } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RemoteWorkspaceCall } from './remote-workspace-terminal-sleep'
import type { WorkspaceSleepDeps, WorkspaceSleepQueue } from './workspace-sleep-execution'
import { sleepWorkspaces } from './workspace-sleep-batch'
import {
  admitDirectVmSuspend,
  hasActiveLocalWorkspaceChat,
  hasHostWorkspaceUnsavedEdits
} from './workspace-sleep-preflight'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'
import type { RuntimeWorkspacesPart } from '../runtime-workspaces-part'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'
import { WORKSPACE_DELETED_ERROR } from '../lifecycle/workspace-lifecycle-command'
import type { RestoredPanes } from '../../session-lifecycle/restored-panes-contract'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'
import {
  explicitKey,
  observeTerminals,
  queueTerminalWorkspaceCommand,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey,
  type ObservingRuntime,
  type LifecycleKeyLookups
} from '../lifecycle/workspace-lifecycle-commands'

export type WorkspaceSleepRuntime = ObservingRuntime &
  ChatHostRuntime & {
    parts: {
      catalog: LifecycleKeyLookups
      workspaces: Pick<
        RuntimeWorkspacesPart,
        'notifyWorkspaceSleep' | 'workspaceLifecycle' | 'workspaceSleepPlatform'
      >
    }
  }

type WorkspaceSleepParts = {
  restoredPanes: Pick<RestoredPanes, 'ensureRestoredPaneStarted'>
  stops: Pick<TerminalStops, 'sleepTerminalsForWorktree'>
  resume: Pick<
    AgentResume,
    'wakeRecordsForWorktree' | 'resumeSleptWorkspaceAgents' | 'wakeWindowHibernatedAgents'
  >
  host?: Pick<RuntimeHost, 'store' | 'service'>
}

/** The paired server's answer, as a call that throws its refusal with the code kept. */
function environmentCall(platform: WorkspaceSleepPlatform | null, environmentId: string) {
  const call: RemoteWorkspaceCall = async (method, params, timeoutMs) => {
    if (!platform) {
      throw Object.assign(new Error('This host has no paired servers.'), {
        code: 'runtime_environment_unavailable'
      })
    }
    const response = await platform.callEnvironment(environmentId, method, params, timeoutMs)
    if (response.ok) {
      return response.result
    }
    // The code survives, so an older server's method_not_found takes the legacy sleep.
    throw Object.assign(new Error(response.error.message), { code: response.error.code })
  }
  return call
}

/** A sleep that kept the workspace open, left a chat unconfirmed, or left its VM running. */
function needsWindowToast(outcome: WorkspaceSleepOutcome): boolean {
  // A delete that cancelled the sleep removed the workspace; nothing was kept open.
  return (
    (outcome.failure !== undefined && outcome.failure !== WORKSPACE_DELETED_ERROR) ||
    outcome.chatFailed ||
    outcome.vmSuspendFailure !== undefined
  )
}

export type LocalSleepRequest = WorkspaceSleepRequest & {
  workerRelease?: ChatWorkerRelease
  /** A WSL move's: also sleep a workspace the lookup misses. */
  savedIfUnlisted?: boolean
}

export class WorkspaceSleepCoordinator {
  /** Reopening during sleep prevents subsequent VM suspension. */
  private readonly reopenings = new Map<string, number>()
  private readonly vmOperations = new Map<string, Promise<void>>()
  /** The VM operations asked for per workspace, in order, until each settles. */
  private readonly pendingVmOperations = new Map<string, VmOperation[]>()
  private readonly sleepRequests = new WorkspaceSleepRequests()

  constructor(
    private readonly runtime: WorkspaceSleepRuntime,
    private readonly parts: WorkspaceSleepParts
  ) {}

  sleep(request: LocalSleepRequest, admit?: WorkspaceChatStopAdmission) {
    for (const { worktreeId } of request.targets) {
      this.sleepRequests.noteRequested(worktreeId)
    }
    return sleepWorkspaces(this.deps(request), this.queue(), request, admit)
  }

  /** A project move's, outside the queue: a removed workspace may have nothing to look its queue up by. */
  readonly stopOwnChats = (id: string) => this.deps().stopOwnChats(id, false, undefined, true)

  /** A phone is answered on acceptance: it ignores the result and chat stops can outlast its request timeout. */
  async sleepOwnWorktree(
    worktreeId: string,
    opts: { replyOnAcceptance?: boolean; markChatsAsleep?: boolean }
  ): Promise<{ worktreeId: string } & Partial<WorkspaceSleepOutcome>> {
    const self = { kind: 'self' } as const
    const sleeping = this.sleep({
      targets: [{ worktreeId, terminalHost: self, chatHosts: [self] }],
      markChatsAsleep: opts.markChatsAsleep !== false
    }).then((outcomes) => {
      // The phone cannot report sleep failures, so notify the desktop.
      for (const outcome of outcomes.filter(needsWindowToast)) {
        this.runtime.parts.workspaces.notifyWorkspaceSleep({ worktreeId, phase: 'failed', outcome })
      }
      return outcomes
    })
    if (opts.replyOnAcceptance) {
      void sleeping.catch((error: unknown) =>
        console.error('[workspace-sleep] sleep failed', { worktreeId, error })
      )
      return { worktreeId }
    }
    const [slept] = await sleeping
    // An unproven stop is never reported as asleep.
    if (slept?.failure) {
      throw new Error(slept.failure)
    }
    return slept ?? { worktreeId }
  }

  noteReopened(worktreeId: string): void {
    this.reopenings.set(worktreeId, (this.reopenings.get(worktreeId) ?? 0) + 1)
  }

  /** Queue wake behind sleep and await agent starts so later sleep/delete cannot overtake it. */
  wake(worktreeId: string): Promise<void> {
    this.noteReopened(worktreeId)
    return queueTerminalWorkspaceCommand(this.runtime, `id:${worktreeId}`, {
      kind: 'wake',
      run: async () => {
        await this.parts.resume.resumeSleptWorkspaceAgents(worktreeId)
        this.parts.resume.wakeWindowHibernatedAgents(worktreeId)
      }
    })
  }

  /** The one path that resumes a workspace's recipe VM. Each workspace's VM resumes and suspends
   *  one at a time, so a wake behind a running suspend resumes the VM it leaves asleep, and a wake
   *  behind another wake finds the VM already up (the recipe's resume only runs on a suspended VM).
   *  Not through the lifecycle queue: that waits to observe the workspace's host, which is the VM
   *  this wake brings back. */
  wakeVm(worktreeId: string): Promise<EphemeralVmRuntimeRecord | null> {
    const platform = this.runtime.parts.workspaces.workspaceSleepPlatform
    if (!platform?.ownsVm(worktreeId)) {
      return Promise.resolve(null)
    }
    this.noteReopened(worktreeId)
    const request = platform.acceptWake(worktreeId)
    const run = this.afterVmOperations(worktreeId, () => platform.resumeVm(worktreeId, request))
    return this.trackVmOperation(worktreeId, { kind: 'wake', settled: run }, run)
  }

  /** Runs a VM-destroying operation behind this workspace's running wake or suspend, and ahead of
   *  any asked for later, which then find no VM. Untracked: a destroyed VM is neither up nor asleep. */
  destroyVm<T>(worktreeId: string, destroy: () => Promise<T>): Promise<T> {
    return this.afterVmOperations(worktreeId, destroy)
  }

  /** Where the VM stands, from its pending operations, which outrank its stored record: a wake
   *  still reconnecting has already marked it running, and a running suspend has not yet marked
   *  it suspended. A suspend still waiting its turn leaves the server as it is for now. */
  vmState(worktreeId: string, recordSuspended: boolean): RecipeVmState {
    return vmStateOf(this.pendingVmOperations.get(worktreeId) ?? [], recordSuspended)
  }

  /** Holds a client's open of the workspace until its recipe VM is up: a sleep not yet
   *  suspending leaves the VM up, and a VM asleep or suspending wakes after it. A Sleep asked for
   *  while the open is held wins; the open then ends `slept` and wakes nothing more. */
  async holdOpen(
    worktreeId: string,
    recordSuspended: boolean,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<RecipeVmOpening> {
    signal?.throwIfAborted()
    const state = this.vmState(worktreeId, recordSuspended)
    this.noteReopened(worktreeId)
    if (state === 'up') {
      return 'up'
    }
    const sleep = this.sleepRequests.next(worktreeId)
    const wake =
      state === 'asleep'
        ? this.wakeVm(worktreeId)
        : pendingVmWake(this.pendingVmOperations.get(worktreeId) ?? [])
    try {
      return await holdOpenUntilUp(wake, sleep.requested, timeoutMs, signal)
    } finally {
      sleep.stop()
    }
  }

  /** The user's Suspend VM on a workspace with nothing open to sleep: queued like a sleep's
   *  suspend, so it never runs beside a wake of the same VM, and skipped if the workspace is
   *  opened before its turn. */
  suspendVm(worktreeId: string): Promise<void> {
    const platform = this.runtime.parts.workspaces.workspaceSleepPlatform
    if (!platform?.ownsVm(worktreeId)) {
      return Promise.resolve()
    }
    // A second Suspend VM while one is queued or running would rerun the recipe's suspend on a
    // VM already going to sleep.
    const pending = (this.pendingVmOperations.get(worktreeId) ?? []).at(-1)
    if (pending?.kind === 'suspend') {
      return Promise.resolve()
    }
    // Opening the workspace while this waits its turn keeps the VM up, as it does for a Sleep.
    const at = this.reopenings.get(worktreeId) ?? 0
    return this.queueVmSuspend(
      platform,
      worktreeId,
      () => (this.reopenings.get(worktreeId) ?? 0) === at,
      true
    )
  }

  private queueVmSuspend(
    platform: WorkspaceSleepPlatform,
    worktreeId: string,
    wanted: () => boolean,
    runPreflight = false
  ): Promise<void> {
    const operation: VmOperation = { kind: 'suspend', suspending: false }
    return this.trackVmOperation(
      worktreeId,
      operation,
      this.afterVmOperations(worktreeId, async () => {
        if (!wanted()) {
          return
        }
        if (
          runPreflight &&
          !(await admitDirectVmSuspend(platform, this.deps(), worktreeId, wanted))
        ) {
          return
        }
        operation.suspending = true
        await platform.suspendVm(worktreeId)
      })
    )
  }

  private trackVmOperation<T>(worktreeId: string, operation: VmOperation, run: Promise<T>) {
    return trackPendingVmOperation(this.pendingVmOperations, worktreeId, operation, run)
  }

  /** One VM operation at a time per workspace, whether or not lifecycle queueing is on. */
  private afterVmOperations<T>(worktreeId: string, operation: () => Promise<T>): Promise<T> {
    const run = (this.vmOperations.get(worktreeId) ?? Promise.resolve()).then(operation)
    const settled = run.then(
      () => {},
      () => {}
    )
    this.vmOperations.set(worktreeId, settled)
    void settled.then(() => {
      if (this.vmOperations.get(worktreeId) === settled) {
        this.vmOperations.delete(worktreeId)
      }
    })
    return run
  }

  /** A slept pane was opened: main resumes it, queued like any wake, and the opener attaches. */
  resumePane(pane: RestoredPane, automatic = false): Promise<boolean> {
    return queueTerminalWorkspaceCommand(this.runtime, `id:${pane.worktreeId}`, {
      kind: 'wake',
      run: async () =>
        (await this.parts.restoredPanes.ensureRestoredPaneStarted(pane, { automatic })) !== null
    })
  }

  private deps({
    workerRelease,
    savedIfUnlisted
  }: Pick<LocalSleepRequest, 'workerRelease' | 'savedIfUnlisted'> = {}): WorkspaceSleepDeps {
    const { runtime } = this
    const { stops, resume } = this.parts
    const platform = runtime.parts.workspaces.workspaceSleepPlatform
    return {
      notify: (notice) => runtime.parts.workspaces.notifyWorkspaceSleep(notice),
      sleepOwnTerminals: (id) =>
        stops.sleepTerminalsForWorktree(`id:${id}`, { workerRelease, savedIfUnlisted }),
      callEnvironment: (environmentId) => environmentCall(platform, environmentId),
      hasUnsavedEdits: (target) => hasHostWorkspaceUnsavedEdits(this.parts.host, target),
      hasActiveLocalChat: hasActiveLocalWorkspaceChat,
      ...(workerRelease !== undefined ? { skipPreStopChecks: true } : {}),
      ...(platform?.beforeSuspendVm
        ? {
            beforeSuspendVm: (worktreeId: string) =>
              platform.beforeSuspendVm
                ? platform.beforeSuspendVm(worktreeId)
                : Promise.resolve({ ok: true, skipped: true })
          }
        : {}),
      stopOwnChats: async (worktreeId, markAsleep, admit, projectMove) => {
        await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
        const host = getStructuredAgentSessionHost()
        if (!host) {
          throw new Error('structured_agent_session_host_unavailable')
        }
        return host.sleepWorkspace(worktreeId, markAsleep, admit, workerRelease?.count, projectMove)
      },
      suspendVm: platform
        ? (worktreeId, wanted) => this.queueVmSuspend(platform, worktreeId, wanted)
        : null,
      vmWakeSettled: (worktreeId) =>
        pendingVmWake(this.pendingVmOperations.get(worktreeId) ?? []).catch(() => {}),
      ownRecords: (worktreeId) => resume.wakeRecordsForWorktree(worktreeId),
      watchReopen: (worktreeId) => {
        const at = this.reopenings.get(worktreeId) ?? 0
        return () => (this.reopenings.get(worktreeId) ?? 0) !== at
      }
    }
  }

  private queue(): WorkspaceSleepQueue {
    const { runtime } = this
    const environmentKey = (environmentId: string, worktreeId: string): string =>
      workspaceLifecycleKey(toRuntimeExecutionHostId(environmentId), worktreeId)
    return {
      paused: (target) => {
        const host = target.terminalHost
        const key =
          host.kind === 'environment'
            ? environmentKey(host.environmentId, target.worktreeId)
            : explicitKey(runtime.parts.catalog.listRepos(), `id:${target.worktreeId}`)
        return (
          key !== null &&
          runtime.parts.workspaces.workspaceLifecycle?.pausedKeys().includes(key) === true
        )
      },
      submit: (target, command) => {
        const host = target.terminalHost
        const selector = `id:${target.worktreeId}`
        if (host.kind === 'environment') {
          const call = environmentCall(
            runtime.parts.workspaces.workspaceSleepPlatform,
            host.environmentId
          )
          const key = environmentKey(host.environmentId, target.worktreeId)
          return runWorkspaceLifecycleCommand(runtime.parts.workspaces.workspaceLifecycle, key, {
            ...command,
            // Any answer from the server, even a refusal, is the server answering.
            observe: async () => {
              try {
                await call('terminal.list', { worktree: selector, limit: 1 }, 15_000)
              } catch (error) {
                if (!(error instanceof Error && 'code' in error)) {
                  throw error
                }
              }
            }
          })
        }
        return queueTerminalWorkspaceCommand(runtime, selector, {
          ...command,
          observe: observeTerminals(runtime, selector)
        })
      }
    }
  }
}
