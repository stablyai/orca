import type { Readable } from 'node:stream'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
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

/** How long an exited agent's unpaused, silent stdout may stay open before the relay stops reading it. */
const EXITED_OUTPUT_GRACE_MS = 5000

type HeldJob = {
  job: WindowsKillOnCloseJob
  exited: Promise<void>
  /** Captured once registered so shutdown still knows a relay's state after `relays.clear()`. */
  relay: RelayView | undefined
}

/** What these jobs read of the host's relays. */
type RelayView = {
  readonly stdoutEnded: boolean
  readonly live: boolean
  readonly attachedClientId: string | null
  readonly closeRequested: boolean
  close(grace?: 'brief'): Promise<unknown>
}

/** Each Windows agent's kill-on-close job, held while the agent runs; the daemon's death closes
 *  them all, so no running kept agent's tree outlives the daemon that owns it. */
export class ProviderRelayWindowsJobs {
  private readonly held = new Map<string, HeldJob>()
  /** Asked again on each adopted agent's exit; each removes itself when it settles. */
  private readonly exitWaiters = new Set<(relayId: string) => void>()
  /** Cancels post-exit stdout idle guards on retire or shutdown so timers/listeners never leak. */
  private readonly stdoutWatchers = new Map<string, () => void>()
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
   * Holds a spawned agent's job until it exits. A root the job couldn't take stays the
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
    const held: HeldJob = {
      job,
      exited: managed.exitPromise,
      relay: this.relays.get(relayId)
    }
    this.held.set(relayId, held)
    // Host.spawn registers the relay right after adopt; capture it before any later clear().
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
    void managed.exitPromise.then(() => this.settleExited(relayId, held, managed))
  }

  /**
   * Runs once the agent root exits, whether or not an app has collected it: one Orca stopped
   * (close, idle stop, cap) has its job end what it left; one that exited on its own releases its
   * job at once so a later daemon crash or stop never ends what it launched (a browser, a dev
   * server), while letting paused or streaming stdout drain before cutting off an inherited pipe.
   */
  private settleExited(relayId: string, held: HeldJob, managed: ManagedProviderProcess): void {
    if (this.held.get(relayId) !== held) {
      return
    }
    this.held.delete(relayId)
    const relay = held.relay ?? this.relays.get(relayId)
    if (relay?.closeRequested !== false) {
      held.job.terminate()
      return
    }
    if (!held.job.release()) {
      this.unreleased.add(held.job)
    }
    this.watchInheritedStdout(relayId, managed.child.stdout)
  }

  /**
   * A leftover process may keep the agent's stdout pipe open after the agent exits, which would
   * otherwise stop the relay from announcing the exit. Only cut off after `EXITED_OUTPUT_GRACE_MS`
   * of unpaused, silent reading so backpressure or a large tail never loses unread bytes.
   */
  private watchInheritedStdout(relayId: string, stdout: Readable | undefined): void {
    if (!stdout || stdout.readableEnded || stdout.destroyed || typeof stdout.on !== 'function') {
      return
    }
    this.stdoutWatchers.get(relayId)?.()
    let timer: ReturnType<typeof setTimeout> | null = null
    let listeningData = false
    const clearTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }
    const cleanup = (): void => {
      clearTimer()
      if (this.stdoutWatchers.get(relayId) === cleanup) {
        this.stdoutWatchers.delete(relayId)
      }
      stdout.off('end', cleanup)
      stdout.off('close', cleanup)
      stdout.off('pause', onPause)
      stdout.off('resume', onResume)
      if (listeningData) {
        listeningData = false
        stdout.off('data', onData)
      }
    }
    const arm = (): void => {
      clearTimer()
      if (stdout.readableEnded || stdout.destroyed || stdout.readableFlowing !== true) {
        return
      }
      timer = setTimeout(() => {
        timer = null
        if (stdout.readableEnded || stdout.destroyed || stdout.readableFlowing !== true) {
          return
        }
        if (stdout.readableLength > 0) {
          arm()
          return
        }
        cleanup()
        stdout.once('end', () => stdout.destroy())
        stdout.push(null)
      }, EXITED_OUTPUT_GRACE_MS)
      timer.unref?.()
    }
    const onPause = (): void => {
      clearTimer()
    }
    const onData = (): void => {
      arm()
    }
    const attachData = (): void => {
      if (!listeningData && stdout.readableFlowing === true) {
        listeningData = true
        stdout.on('data', onData)
      }
    }
    const onResume = (): void => {
      attachData()
      arm()
    }
    this.stdoutWatchers.set(relayId, cleanup)
    stdout.once('end', cleanup)
    stdout.once('close', cleanup)
    stdout.on('pause', onPause)
    stdout.on('resume', onResume)
    attachData()
    arm()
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
    this.stdoutWatchers.get(relayId)?.()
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
    for (const stop of this.stdoutWatchers.values()) {
      stop()
    }
    this.stdoutWatchers.clear()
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
      if (!naturalExit || !held.job.release()) {
        held.job.terminate()
      }
    }
    for (const job of this.unreleased) {
      if (!job.release()) {
        job.terminate()
      }
    }
    this.unreleased.clear()
  }
}
