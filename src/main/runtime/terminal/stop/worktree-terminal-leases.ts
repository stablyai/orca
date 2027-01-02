import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type {
  RuntimeWorktreeTerminalSleepState,
  PtyList
} from '../records/runtime-terminal-state-records'
import {
  WorktreeTerminalMutationLock,
  type WorktreeTerminalMutationKind
} from '../../workspaces/lifecycle/worktree-terminal-mutation-lock'
import {
  WorktreeSleepStateMap,
  hostSleepKey,
  listSleepWorkspaceId
} from './worktree-terminal-sleep-key'
import { worktreeIdentityKey } from '#shared/worktree/id'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { WORKTREE_TERMINALS_SLEEPING_ERROR } from '#shared/workspace/lifecycle/workspace-sleep'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { terminalSleepClientEvents } from './worktree-terminal-sleep-events'

/** Who may start or stop a worktree's terminals now, and which worktrees' terminals are asleep. */
export class WorktreeTerminalLeases {
  private readonly lock = new WorktreeTerminalMutationLock()
  readonly sleepStates = new WorktreeSleepStateMap<RuntimeWorktreeTerminalSleepState>()
  private readonly lateEndsByWorktree = new Map<string, number>()

  constructor(private readonly emitClientEvent: (event: RuntimeClientEvent) => void) {}

  hasActiveSpawns(worktreeId: string): boolean {
    return this.lock.hasActiveSpawns(worktreeIdentityKey(worktreeId))
  }

  async acquire(
    worktreeId: string,
    kind: WorktreeTerminalMutationKind,
    deadline?: number
  ): Promise<() => void> {
    return await this.lock.acquire(worktreeIdentityKey(worktreeId), kind, deadline)
  }

  async run<T>(worktreeId: string, operation: () => Promise<T>): Promise<T> {
    // Adoption reconciles terminal records and must exclude concurrent spawns and sleeps.
    const release = await this.acquire(worktreeId, 'exclusive')
    try {
      return await operation()
    } finally {
      release()
    }
  }

  /** `target` is the spawn's own workspace copy: the host whose provider runs it. */
  async acquireSpawn(
    target: HostWorktreeTarget | undefined,
    opts: {
      refuseSleptWorktree?: boolean
      list?: PtyList
      beforeWake?: () => Promise<void> | void
    }
  ): Promise<() => void> {
    if (!target) {
      if (opts.beforeWake) {
        await opts.beforeWake()
      }
      return () => {}
    }
    const worktreeId = target.id
    const release = await this.acquire(worktreeId, 'shared')
    const key = hostSleepKey(target.hostId, listSleepWorkspaceId(worktreeId, opts.list))
    const sleepState = this.sleepStates.get(key)
    // Why: re-checked under the lock, since a sleep can commit while an automatic spawn waits for it.
    if (sleepState && opts.refuseSleptWorktree) {
      release()
      throw new Error(WORKTREE_TERMINALS_SLEEPING_ERROR)
    }
    if (opts.beforeWake) {
      try {
        await opts.beforeWake()
      } catch (error) {
        release()
        throw error
      }
    }
    const currentSleep = this.sleepStates.get(key)
    if (currentSleep?.phase === 'sleeping' || currentSleep?.phase === 'partial') {
      this.sleepStates.delete(key)
      this.emitClientEvent({
        type: 'worktreeTerminalSleepState',
        worktreeId: currentSleep.worktreeId,
        generation: currentSleep.generation,
        phase: 'woken',
        ptyIds: currentSleep.ptyIds,
        terminalHandles: currentSleep.terminalHandles
      })
    }
    return release
  }

  /** Whether the host itself has put (or is putting) this worktree's terminals to sleep. */
  isSleepHeld(worktreeId: string, hostId?: ExecutionHostId, awake?: boolean): boolean {
    if (!hostId) {
      return this.sleepStates.hasWorktree(
        worktreeId,
        awake ? (state) => !state.workerRelease?.stopped : undefined
      )
    }
    const state = this.sleepStates.get(hostSleepKey(hostId, worktreeId))
    return !!state && !(state.workerRelease?.stopped && awake)
  }

  localSleepGeneration(worktreeId: string): number | undefined {
    return this.sleepStates.get(hostSleepKey(LOCAL_EXECUTION_HOST_ID, worktreeId))?.generation
  }

  noteLateSleepEnd(worktreeId: string): void {
    const key = worktreeIdentityKey(worktreeId)
    this.lateEndsByWorktree.set(key, this.lateSleepEnds(worktreeId) + 1)
  }

  /** Terminals that ended only after their sleep was given up, in this run of the app. */
  lateSleepEnds(worktreeId: string): number {
    return this.lateEndsByWorktree.get(worktreeIdentityKey(worktreeId)) ?? 0
  }

  /** Forgets this computer's sleep of a workspace whose terminals now open on another host. */
  forgetLocalSleep(worktreeId: string): void {
    this.sleepStates.delete(hostSleepKey(LOCAL_EXECUTION_HOST_ID, worktreeId))
  }

  /** Resolves once a sleep of the worktree in flight has finished stopping its terminals. */
  async settleSleep(worktreeId: string): Promise<void> {
    ;(await this.acquire(physicalWorkspaceOf(worktreeId), 'shared'))()
  }

  sleepClientEvents(): RuntimeClientEvent[] {
    return terminalSleepClientEvents(this.sleepStates.values())
  }
}
