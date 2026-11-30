import { spawnProcess } from '@orca/process-host'
import type { ProviderProcessSpawner } from '../provider-process/provider-process-spawn'
import { windowsJobObjectApi, type WindowsJobObjectApi } from './windows-job-object'

/** A kill-on-close job that holds every process it spawns. Job membership survives a parent's
 *  exit, so a member's orphans stay members, and terminating the job (or dropping this object,
 *  whose handle then closes) ends all of them. */
export class WindowsKillOnCloseJob {
  private ended = false
  /** The last spawn's root could not be put in the job, so its tree has no owner here. */
  unassigned = false

  private constructor(
    private readonly api: WindowsJobObjectApi,
    private readonly job: unknown
  ) {}

  static create(
    api: WindowsJobObjectApi | null = windowsJobObjectApi(),
    { allowBreakaway = false }: { allowBreakaway?: boolean } = {}
  ): WindowsKillOnCloseJob | null {
    const job = api?.createKillOnCloseJob(allowBreakaway) ?? null
    return api && job !== null ? new WindowsKillOnCloseJob(api, job) : null
  }

  /** Assigns the root the moment it exists, before it can start children of its own. */
  readonly spawn: ProviderProcessSpawner = (spec) => {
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

  /** Ends every process still in the job, orphans included, and closes it. */
  terminate(): void {
    if (this.ended) {
      return
    }
    this.ended = true
    try {
      this.api.terminateJob(this.job)
    } catch {
      // Already closed.
    }
  }
}
