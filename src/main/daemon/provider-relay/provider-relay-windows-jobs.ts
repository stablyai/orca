import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { windowsJobObjectApi } from '../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../windows/windows-kill-on-close-job'
import { waitAtMost } from './provider-relay-bounded-wait'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh
} from '../../windows/windows-process-table'
import {
  windowsProcessDescendants,
  type WindowsProcessIdentity,
  type WindowsProcessTreeJobControls
} from '../../windows/windows-process-tree-identity'

export type AdoptedWindowsRelay = {
  windowsRootIdentity?: WindowsProcessIdentity | null
  /** Upper bound recorded while the root process handle still held its PID, before CloseHandle. */
  windowsRootHandleReleasedAtMs?: () => number | null
  windowsJob: WindowsProcessTreeJobControls
}

type HeldJob = {
  job: WindowsKillOnCloseJob
  exited: Promise<void>
  /** Positive pre-assignment ownership: root joined suspended, or catch-up verified every child. */
  owned: boolean
  catchingUp?: Promise<void>
  /** Captured once registered so shutdown still knows a relay's state after `relays.clear()`. */
  relay: RelayView | undefined
}

/** What these jobs read of the host's relays. */
type RelayView = {
  readonly live: boolean
  readonly attachedClientId: string | null
  readonly closeRequested: boolean
  readonly closeState?: {
    readonly closing: boolean
    readonly listed?: { readonly treeCloseRetryable?: true }
    waitForClose(): Promise<void>
    endOwnedTree?: () => boolean
  }
  close(grace?: 'brief'): Promise<unknown>
}

/** Each Windows agent's kill-on-close job, held while the root runs; the daemon's death closes
 *  them all, so no running kept agent's tree outlives the daemon that owns it. */
export class ProviderRelayWindowsJobs {
  private readonly held = new Map<string, HeldJob>()
  /** Asked again on each adopted agent's exit; each removes itself when it settles. */
  private readonly exitWaiters = new Set<(relayId: string) => void>()
  /** A job refused a root once; this daemon's jobs can't be trusted to hold the next one. */
  private jobsRefused = false
  /** Jobs whose release failed: kept referenced, since dropping one would end its members. */
  private readonly unreleased = new Set<WindowsKillOnCloseJob>()
  /** Relays whose job held the whole tree and was ended; forgotten with the relay. */
  private readonly ended = new Set<string>()
  /** Relays whose job was terminated (by close or endDetached); forgotten with the relay. */
  private readonly terminated = new Set<string>()

  constructor(
    private readonly platform: NodeJS.Platform,
    private readonly relays: ReadonlyMap<string, RelayView>,
    /** Told once this daemon stops relaying Windows launches, so nothing new is offered its front. */
    private readonly onRefused: () => void = () => {}
  ) {}

  private refuse(): void {
    this.jobsRefused = true
    this.onRefused()
  }

  /** Windows relays only where a kill-on-close job can tie each agent's tree to this daemon. */
  get supported(): boolean {
    return this.platform !== 'win32' || windowsJobObjectApi()?.releaseJob !== undefined
  }

  /** A fresh job for the next spawn; null off Windows, and 'unavailable' when one can't be made. */
  create(): WindowsKillOnCloseJob | null | 'unavailable' {
    if (this.platform !== 'win32') {
      return null
    }
    return (
      (!this.jobsRefused && WindowsKillOnCloseJob.create(undefined, { outsideCallerJob: true })) ||
      'unavailable'
    )
  }

  /**
   * Holds a spawned agent's job until the root exits. A root the job couldn't take stays the
   * chat's one agent (ending it first could leave a survivor beside the app's own launch), but this
   * daemon relays no more Windows launches, which then start as today.
   */
  adopt(
    relayId: string,
    job: WindowsKillOnCloseJob | null,
    managed: ManagedProviderProcess,
    log: (event: string, details?: Record<string, unknown>) => void
  ): AdoptedWindowsRelay {
    if (!job) {
      return {
        windowsRootIdentity: undefined,
        windowsRootHandleReleasedAtMs: undefined,
        windowsJob: this.closeJob(relayId)
      }
    }
    // One subscription per agent, however often a refused client asks again.
    void managed.exitPromise.then(() => {
      for (const waiter of this.exitWaiters) {
        waiter(relayId)
      }
    })
    // Read while libuv still holds the root's handle, so this is its own creation time.
    const rootPid = managed.child.pid
    const rootBorn = rootPid === undefined ? null : readWindowsProcessCreationTime(rootPid)
    const rootIdentity =
      rootPid !== undefined && rootBorn !== null ? { pid: rootPid, born: rootBorn } : null
    const adopted: AdoptedWindowsRelay = {
      windowsRootIdentity: rootIdentity,
      windowsRootHandleReleasedAtMs: () => job.rootHandleReleasedAtMs,
      windowsJob: this.closeJob(relayId, job)
    }
    if (job.unassigned) {
      this.refuse()
      log('relay-unowned', { relayId, pid: rootPid })
      return adopted
    }
    const held: HeldJob = {
      job,
      exited: managed.exitPromise,
      owned: job.assignedBeforeRun,
      relay: this.relays.get(relayId)
    }
    this.held.set(relayId, held)
    if (!held.relay) {
      queueMicrotask(() => {
        held.relay ??= this.relays.get(relayId)
      })
    }
    if (!held.owned && rootIdentity) {
      held.catchingUp = this.catchUp(relayId, job, rootIdentity.pid, rootIdentity.born, log)
    }
    // Preserve descendants as soon as the root exits naturally, so a later daemon crash or stop
    // cannot end them; an explicit close still terminates the whole job.
    void managed.exitPromise.then(() => this.settleExitedJob(relayId, held))
    return adopted
  }

  /** True off Windows, or once this relay's Windows job holds its spawned tree. */
  async owns(relayId: string): Promise<boolean> {
    const held = this.held.get(relayId)
    await held?.catchingUp
    return this.platform !== 'win32' || held?.owned === true
  }

  /** Job controls for a relay's forced close: check membership, check prior end, and end once verified. */
  closeJob(relayId: string, job?: WindowsKillOnCloseJob): WindowsProcessTreeJobControls {
    return {
      holds: (pid) => this.held.get(relayId)?.job.holds(pid) === true,
      terminate: () => this.terminateForClose(relayId),
      wasTerminated: () => Boolean(job?.terminated) || this.terminated.has(relayId)
    }
  }

  /** Ends the relay's job once tree exit is verified (or unobservable). */
  terminateForClose(relayId: string): boolean {
    const held = this.held.get(relayId)
    const relay = held?.relay ?? this.relays.get(relayId)
    if (!held || relay?.closeRequested === false) {
      return false
    }
    this.held.delete(relayId)
    return this.end(relayId, held)
  }

  /** Associates the relay created right after `adopt` before any later `relays.clear()`. */
  bindRelay(relayId: string, relay: RelayView): void {
    const held = this.held.get(relayId)
    if (held) {
      held.relay = relay
      if (relay.closeState) {
        relay.closeState.endOwnedTree = () => this.endExited(relayId)
      }
    }
  }

  private settleExitedJob(relayId: string, held: HeldJob): void {
    if (this.held.get(relayId) !== held) {
      return
    }
    const relay = held.relay ?? this.relays.get(relayId)
    // Let an in-flight explicit close finish taskkill before TerminateJobObject races it.
    if (relay?.closeRequested !== false && relay?.closeState?.closing) {
      void relay.closeState.waitForClose().then(() => this.settleExitedJob(relayId, held))
      return
    }
    // Keep the job held while close retries still need its members' parent chains intact.
    if (relay?.closeRequested !== false && relay?.closeState?.listed?.treeCloseRetryable) {
      return
    }
    this.held.delete(relayId)
    if (relay?.closeRequested !== false) {
      this.end(relayId, held)
    } else if (!held.job.release()) {
      this.unreleased.add(held.job)
    }
  }

  private end(relayId: string, held: HeldJob): boolean {
    const terminated = held.job.terminate()
    if (terminated) {
      this.terminated.add(relayId)
      if (held.owned) {
        this.ended.add(relayId)
      }
    }
    return terminated
  }

  /**
   * After the root's exit, ends now what an agent Orca stopped left in its job. True once the job
   * that held its whole tree is ended: no process the agent started inside it still runs.
   */
  endExited(relayId: string): boolean {
    const held = this.held.get(relayId)
    const relay = held?.relay ?? this.relays.get(relayId)
    if (held && relay && !relay.live && relay.closeRequested) {
      this.held.delete(relayId)
      this.end(relayId, held)
    }
    return this.ended.has(relayId)
  }

  /**
   * Puts in the job whatever the root started before its own assignment. Windows keeps a child's
   * parent pid and creation time, so one is found even after the root exited. One that still can't
   * be held means this daemon's jobs can't be trusted, so it relays no more Windows launches.
   * Every pid is matched to its creation time first, so a reused one is never taken.
   */
  private async catchUp(
    relayId: string,
    job: WindowsKillOnCloseJob,
    rootPid: number,
    rootBorn: number,
    log: (event: string, details?: Record<string, unknown>) => void
  ): Promise<void> {
    const rows = await readWindowsProcessIdentityTableFresh().catch(() => null)
    const held = this.held.get(relayId)
    if (!rows || held?.job !== job) {
      return
    }
    const strictTree = windowsProcessDescendants(rows, { pid: rootPid, born: rootBorn }, true)
    // A child of unknown age is never taken: it may be a stranger's.
    const tree =
      strictTree ?? windowsProcessDescendants(rows, { pid: rootPid, born: rootBorn }, false)
    if (!tree) {
      return
    }
    const rootPresent = rows.some((row) => row.pid === rootPid && row.creationTimeMs === rootBorn)
    const outside: number[] = []
    let allInJob = strictTree !== null && rootPresent && job.holds(rootPid) === true
    for (const { pid, born } of tree) {
      const heldNow = job.holds(pid)
      if (heldNow === true) {
        continue
      }
      allInJob = false
      if (
        heldNow === false &&
        readWindowsProcessCreationTime(pid) === born &&
        !job.assign(pid) &&
        job.holds(pid) === false
      ) {
        outside.push(pid)
      }
    }
    if (outside.length > 0) {
      this.refuse()
      log('relay-tree-unowned', { relayId, pids: outside })
    } else if (allInJob) {
      held.owned = true
    }
  }

  /**
   * Ends every agent no app holds at once: its whole job (one kernel call, no tree walk), or a
   * close where it has none. True once each is seen to exit within `waitMs`; false leaves the
   * caller to refuse, since a writer may still run.
   */
  async endDetached(waitMs: number): Promise<boolean> {
    const ending = [...this.relays].filter(([, relay]) => relay.live && !relay.attachedClientId)
    for (const [relayId, relay] of ending) {
      const held = this.held.get(relayId)
      if (held) {
        this.held.delete(relayId)
        if (held.job.terminate()) {
          this.terminated.add(relayId)
        }
      } else {
        void relay.close('brief').catch(() => {})
      }
    }
    // Counted down per exit, so staggered exits cost one step each rather than a rescan.
    const pending = new Set(ending.filter(([, relay]) => relay.live).map(([relayId]) => relayId))
    if (pending.size > 0) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer)
          this.exitWaiters.delete(check)
          resolve()
        }
        const check = (relayId: string): void => {
          if (pending.delete(relayId) && pending.size === 0) {
            done()
          }
        }
        const timer = setTimeout(done, waitMs)
        this.exitWaiters.add(check)
      })
    }
    return ending.every(([, relay]) => !relay.live)
  }

  /**
   * After the agent's own exit (a live one is given its close first): one Orca stopped has its job
   * end what it left behind, while one that exited on its own releases it, so what it launched on
   * purpose (a browser, a dev server) keeps running, as on macOS and Linux.
   */
  retire(relayId: string): void {
    this.ended.delete(relayId)
    this.terminated.delete(relayId)
    const held = this.held.get(relayId)
    if (!held) {
      return
    }
    this.held.delete(relayId)
    const relay = held.relay ?? this.relays.get(relayId)
    void held.exited.then(() => {
      if (relay?.closeRequested !== false) {
        held.job.terminate()
      } else if (!held.job.release()) {
        this.unreleased.add(held.job)
      }
    })
  }

  /** Each agent's own close runs first (`closing`); its job then ends what it left, or the agent
   *  if it hangs past `waitMs`. One that already exited on its own keeps what it launched. */
  async dispose(closing: Promise<unknown>, waitMs: number): Promise<void> {
    const jobs = [...this.held.entries()].map(([relayId, held]) => {
      const relay = held.relay ?? this.relays.get(relayId)
      return {
        held,
        naturalExit: relay !== undefined && !relay.live && !relay.closeRequested
      }
    })
    this.held.clear()
    this.ended.clear()
    this.terminated.clear()
    await waitAtMost(Promise.all([closing, ...jobs.map(({ held }) => held.exited)]), waitMs)
    for (const { held, naturalExit } of jobs) {
      if (naturalExit) {
        held.job.release()
      } else {
        held.job.terminate()
      }
    }
    for (const job of this.unreleased) {
      job.release()
    }
    this.unreleased.clear()
  }
}
