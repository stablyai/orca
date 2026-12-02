import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { ProviderChild } from '../../provider-process/provider-child'
import type { ProviderProcessTree } from '../../provider-process/provider-process-close'
import type { DescendantTreeVerdict } from '../../pty/process-retirement/pty-descendant-exit-verification'
import { windowsJobObjectApi } from '../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../windows/windows-kill-on-close-job'
import { waitAtMost } from './provider-relay-bounded-wait'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh
} from '../../windows/windows-process-table'
import {
  childrenByParent,
  descendants
} from '../../codex/app-server/shared-servers/codex-shared-host-process-reading'

type HeldJob = {
  job: WindowsKillOnCloseJob
  exited: Promise<void>
  /** Captured once registered so shutdown still knows a relay's state after `relays.clear()`. */
  relay: RelayView | undefined
  /** Set if catchUp saw a descendant that could not be put in the job. */
  treeUnowned?: boolean
}

/** What these jobs read of the host's relays. */
type RelayView = {
  readonly live: boolean
  readonly attachedClientId: string | null
  readonly closeRequested: boolean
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
    job: WindowsKillOnCloseJob,
    managed: ManagedProviderProcess,
    log: (event: string, details?: Record<string, unknown>) => void
  ): void {
    // One subscription per agent, however often a refused client asks again.
    void managed.exitPromise.then(() => {
      for (const waiter of this.exitWaiters) {
        waiter(relayId)
      }
    })
    if (job.unassigned) {
      this.refuse()
      log('relay-unowned', { relayId, pid: managed.child.pid })
      return
    }
    const held: HeldJob = { job, exited: managed.exitPromise, relay: this.relays.get(relayId) }
    this.held.set(relayId, held)
    if (!held.relay) {
      queueMicrotask(() => {
        held.relay ??= this.relays.get(relayId)
      })
    }
    // Read while libuv still holds the root's handle, so this is its own creation time.
    const rootPid = managed.child.pid
    const rootBorn = rootPid === undefined ? null : readWindowsProcessCreationTime(rootPid)
    if (rootPid !== undefined && rootBorn !== null) {
      void this.catchUp(relayId, job, rootPid, rootBorn, log)
    }
    // Preserve descendants as soon as the root exits naturally, so a later daemon crash or stop
    // cannot end them; an explicit close still terminates the whole job.
    void managed.exitPromise.then(() => this.settleExitedJob(relayId, held))
  }

  /** Associates the relay created right after `adopt` before any later `relays.clear()`. */
  bindRelay(relayId: string, relay: RelayView): void {
    const held = this.held.get(relayId)
    if (held) {
      held.relay = relay
    }
  }

  /** Job-backed tree proof: job membership survives root exit and reparenting. */
  tree(
    relayId: string,
    child: Pick<ProviderChild, 'kill'>,
    exited: () => boolean
  ): ProviderProcessTree | undefined {
    const held = this.held.get(relayId)
    if (!held) {
      return undefined
    }
    let treeVerdict: DescendantTreeVerdict = 'unverifiable'
    let forcedReapAttempted = false
    let killDelivered = false
    return {
      capture: async () => {},
      reap: async (): Promise<DescendantTreeVerdict> => {
        const live = !exited()
        if (live) {
          forcedReapAttempted = true
        }
        const relay = held.relay ?? this.relays.get(relayId)
        if (relay?.closeRequested === false) {
          return treeVerdict
        }
        if (this.held.get(relayId) === held) {
          this.held.delete(relayId)
        }
        const terminated = held.job.terminate()
        if (live) {
          try {
            child.kill('SIGKILL')
          } catch {
            // Exact-root cleanup cannot retract successful job termination.
          }
        }
        if (terminated) {
          killDelivered = true
          if (!held.treeUnowned) {
            treeVerdict = 'exited'
          }
        }
        return treeVerdict
      },
      get treeVerdict() {
        return treeVerdict
      },
      get forcedReapAttempted() {
        return forcedReapAttempted
      },
      get killDelivered() {
        return killDelivered
      }
    }
  }

  private settleExitedJob(relayId: string, held: HeldJob): void {
    if (this.held.get(relayId) !== held) {
      return
    }
    this.held.delete(relayId)
    const relay = held.relay ?? this.relays.get(relayId)
    if (relay?.closeRequested !== false) {
      held.job.terminate()
    } else if (!held.job.release()) {
      this.unreleased.add(held.job)
    }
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
    if (!rows || this.held.get(relayId)?.job !== job) {
      return
    }
    const born = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
    // A root that exited and whose pid was reused: the children listed are another process's.
    if (born.has(rootPid) && born.get(rootPid) !== rootBorn) {
      return
    }
    // Windows keeps a dead parent's pid: a child older than its "parent" belongs to an earlier one.
    const ownChild = (child: number, parent: number): boolean => {
      const childBorn = born.get(child)
      const parentBorn = parent === rootPid ? rootBorn : born.get(parent)
      return childBorn !== undefined && parentBorn !== undefined && childBorn >= parentBorn
    }
    const children = childrenByParent(rows.map((row) => [row.pid, row.ppid] as const))
    const outside = descendants(children, rootPid, ownChild).filter(
      (pid) =>
        job.holds(pid) === false &&
        readWindowsProcessCreationTime(pid) === born.get(pid) &&
        !job.assign(pid) &&
        job.holds(pid) === false
    )
    if (outside.length > 0) {
      const held = this.held.get(relayId)
      if (held?.job === job) {
        held.treeUnowned = true
      }
      this.refuse()
      log('relay-tree-unowned', { relayId, pids: outside })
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
        held.job.terminate()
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
