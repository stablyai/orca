import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { windowsJobObjectApi } from '../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../windows/windows-kill-on-close-job'
import { waitAtMost } from './provider-relay-bounded-wait'
import { readWindowsProcessIdentityTableFresh } from '../../windows/windows-process-table'
import {
  childrenByParent,
  descendants
} from '../../codex/app-server/shared-servers/codex-shared-host-process-reading'

/** How far before the adoption a child of the root may have started and still be its own. */
const ROOT_BIRTH_SLACK_MS = 5000
/** How long an exited agent's stdout may stay open before what holds it is ended. */
const EXITED_OUTPUT_GRACE_MS = 5000

type HeldJob = { job: WindowsKillOnCloseJob; exited: Promise<void> }

/** Each Windows agent's kill-on-close job, held until its relay goes; the daemon's death closes
 *  them all, so no kept agent's tree outlives the daemon that owns it. */
export class ProviderRelayWindowsJobs {
  private readonly held = new Map<string, HeldJob>()
  /** A job refused a root once; this daemon's jobs can't be trusted to hold the next one. */
  private jobsRefused = false

  constructor(
    private readonly platform: NodeJS.Platform,
    private readonly relay: (relayId: string) => { readonly stdoutEnded: boolean } | undefined
  ) {}

  /** Windows relays only where a kill-on-close job can tie each agent's tree to this daemon. */
  get supported(): boolean {
    return this.platform !== 'win32' || windowsJobObjectApi() !== null
  }

  /** A fresh job for the next spawn; null off Windows, and 'unavailable' when one can't be made. */
  create(): WindowsKillOnCloseJob | null | 'unavailable' {
    if (this.platform !== 'win32') {
      return null
    }
    return (!this.jobsRefused && WindowsKillOnCloseJob.create()) || 'unavailable'
  }

  /**
   * Holds a spawned agent's job until its relay is retired. A root the job couldn't take stays the
   * chat's one agent (ending it first could leave a survivor beside the app's own launch), but this
   * daemon relays no more Windows launches, which then start as today.
   */
  adopt(
    relayId: string,
    job: WindowsKillOnCloseJob,
    managed: ManagedProviderProcess,
    log: (event: string, details?: Record<string, unknown>) => void
  ): void {
    if (job.unassigned) {
      this.jobsRefused = true
      log('relay-unowned', { relayId, pid: managed.child.pid })
      return
    }
    this.held.set(relayId, { job, exited: managed.exitPromise })
    const rootPid = managed.child.pid
    if (rootPid !== undefined) {
      void this.catchUp(relayId, job, rootPid, Date.now() - ROOT_BIRTH_SLACK_MS, log)
    }
    // Something the agent started may hold its stdout open past its exit, so the chat never
    // hears the exit; ending the job releases it.
    void managed.exitPromise.then(() => {
      setTimeout(() => {
        if (this.held.get(relayId)?.job === job && this.relay(relayId)?.stdoutEnded === false) {
          job.terminate()
        }
      }, EXITED_OUTPUT_GRACE_MS).unref?.()
    })
  }

  /**
   * Puts in the job whatever the root started before its own assignment. Windows keeps a child's
   * parent pid and creation time, so one is found even after the root exited. One that still can't
   * be held means this daemon's jobs can't be trusted, so it relays no more Windows launches.
   */
  private async catchUp(
    relayId: string,
    job: WindowsKillOnCloseJob,
    rootPid: number,
    fallbackRootBornMs: number,
    log: (event: string, details?: Record<string, unknown>) => void
  ): Promise<void> {
    const rows = await readWindowsProcessIdentityTableFresh().catch(() => null)
    if (!rows || this.held.get(relayId)?.job !== job) {
      return
    }
    const born = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
    const rootBorn = born.get(rootPid) ?? fallbackRootBornMs
    // Windows keeps a dead parent's pid: a child older than its "parent" belongs to an earlier one.
    const ownChild = (child: number, parent: number): boolean => {
      const childBorn = born.get(child)
      const parentBorn = parent === rootPid ? rootBorn : born.get(parent)
      return childBorn === undefined || parentBorn === undefined || childBorn >= parentBorn
    }
    const children = childrenByParent(rows.map((row) => [row.pid, row.ppid] as const))
    const outside = descendants(children, rootPid, ownChild).filter(
      (pid) => job.holds(pid) === false && !job.assign(pid) && job.holds(pid) === false
    )
    if (outside.length > 0) {
      this.jobsRefused = true
      log('relay-tree-unowned', { relayId, pids: outside })
    }
  }

  /** A retired relay's agent may have left processes behind; its job ends them once the agent's
   *  own close (which a live one is given) has run. */
  retire(relayId: string): void {
    const held = this.held.get(relayId)
    if (!held) {
      return
    }
    this.held.delete(relayId)
    void held.exited.then(() => held.job.terminate())
  }

  /** Each agent's own close runs first (`closing`); its job then ends what it left, or the agent
   *  if it hangs past `waitMs`. */
  async dispose(closing: Promise<unknown>, waitMs: number): Promise<void> {
    const jobs = [...this.held.values()]
    this.held.clear()
    await waitAtMost(Promise.all([closing, ...jobs.map(({ exited }) => exited)]), waitMs)
    for (const { job } of jobs) {
      job.terminate()
    }
  }
}
