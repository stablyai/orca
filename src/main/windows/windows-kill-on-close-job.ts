import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import type { ProviderProcessSpawner } from '../provider-process/provider-process-spawn'
import { windowsJobObjectApi, type WindowsJobObjectApi } from './windows-job-object'
import { spawnSuspendedChildInJob } from './windows-job-suspended-child'

/** Job membership survives a parent's exit, so closing the job also ends orphaned members. */
export class WindowsKillOnCloseJob {
  private ended = false
  private jobTerminated = false
  private terminateSucceeded = false
  /** The last spawn's root could not be put in the job, so its tree has no owner here. */
  unassigned = false
  /** The last spawn's root joined the job suspended, before it could start any child. */
  assignedBeforeRun = false
  /** Runs synchronously before resume once an asynchronous outside-caller start creates the root. */
  onRootCreated?: () => void
  private lastRootHandleReleasedAtMs: () => number | null = () => null

  private constructor(
    private readonly api: WindowsJobObjectApi,
    private readonly job: unknown,
    private readonly outsideCallerJob: boolean
  ) {}

  /** outsideCallerJob starts each root suspended and outside Orca's own jobs (so a daemon's
   *  kill-on-close host job never holds what a released tree left running), in a job that allows
   *  breakaway, as outside Orca: installers keep working, and Git Bash's children (Git Bash asks
   *  for breakaway for each one) leave the job and outlive its end. */
  static create(
    api: WindowsJobObjectApi | null = windowsJobObjectApi(),
    { outsideCallerJob = false }: { outsideCallerJob?: boolean } = {}
  ): WindowsKillOnCloseJob | null {
    const job = api?.createKillOnCloseJob(outsideCallerJob) ?? null
    return api && job !== null ? new WindowsKillOnCloseJob(api, job, outsideCallerJob) : null
  }

  /** Preserve caller jobs and require private job membership before the root can run. */
  readonly spawnContained: ProviderProcessSpawner = (spec) => this.launch(spec, true)

  /** Outside-caller jobs assign the root before it runs where the suspended launcher allows it;
   *  otherwise it joins just after it starts, when it may already have started children. */
  readonly spawn: ProviderProcessSpawner = (spec) => this.launch(spec, false)

  private launch(spec: ProcessSpec, requireNestedJob: boolean): ChildProcess {
    this.unassigned = false
    this.assignedBeforeRun = false
    this.lastRootHandleReleasedAtMs = () => null
    if (requireNestedJob || this.outsideCallerJob) {
      const started = spawnSuspendedChildInJob(this.api, this.job, spec, {
        requireNestedJob,
        onCreated: ({ assigned, handleReleasedAtMs }) => {
          this.assignedBeforeRun = assigned
          this.unassigned = !assigned
          this.lastRootHandleReleasedAtMs = handleReleasedAtMs
          this.onRootCreated?.()
        }
      })
      if (!started) {
        throw new Error(
          requireNestedJob
            ? 'Suspended nested Windows job launch unavailable'
            : 'Suspended Windows job launch unavailable'
        )
      }
      if (requireNestedJob) {
        this.unassigned = !started.assigned
        this.assignedBeforeRun = started.assigned
        this.lastRootHandleReleasedAtMs = started.handleReleasedAtMs
      }
      return started.child
    }
    const child = spawnProcess(spec)
    if (child.pid !== undefined) {
      // Same tick as the spawn: libuv holds the child's handle until the loop reaps its exit, so
      // Windows can't have reused this pid yet.
      this.unassigned = !this.api.assignProcessToJob(this.job, child.pid)
    }
    return child
  }

  /** Puts one more process in the job; false when it couldn't (or it already ended). */
  assign(pid: number): boolean {
    return this.api.assignProcessToJob(this.job, pid)
  }

  /** null when the process could not be opened. */
  holds(pid: number): boolean | null {
    return this.api.isProcessInJob(this.job, pid)
  }

  /** Closes the job without ending its members, as a normal exit leaves them on macOS and Linux.
   *  False when it couldn't: the job stays open (and this object must stay referenced), since
   *  closing it would end them. */
  release(): boolean {
    if (this.ended) {
      return true
    }
    this.ended = this.api.releaseJob?.(this.job) === true
    return this.ended
  }

  /** Upper bound recorded while the last spawned root's handle still held its PID, or null. */
  get rootHandleReleasedAtMs(): number | null {
    return this.lastRootHandleReleasedAtMs()
  }

  /** True once `terminate()` ran (separate from `release()`, which leaves members running). */
  get terminated(): boolean {
    return this.jobTerminated
  }

  /** Ends every process still in the job, orphans included, and closes it. */
  terminate(): boolean {
    if (this.ended) {
      return this.terminateSucceeded
    }
    this.ended = true
    this.jobTerminated = true
    try {
      this.terminateSucceeded = this.api.terminateJob(this.job) === true
    } catch {
      // Already closed.
    }
    return this.terminateSucceeded
  }
}
