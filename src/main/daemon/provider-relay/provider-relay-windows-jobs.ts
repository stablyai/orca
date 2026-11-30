import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { windowsJobObjectApi } from '../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../windows/windows-kill-on-close-job'
import { waitAtMost } from './provider-relay-bounded-wait'

/** How long an exited agent's stdout may stay open before what holds it is ended. */
const EXITED_OUTPUT_GRACE_MS = 5000
/** How long an agent its job couldn't take may take to end; under the app's 30 s spawn wait. */
const UNOWNED_EXIT_WAIT_MS = 20_000

type HeldJob = { job: WindowsKillOnCloseJob; exited: Promise<void> }

/** Each Windows agent's kill-on-close job, held until its relay goes; the daemon's death closes
 *  them all, so no kept agent's tree outlives the daemon that owns it. */
export class ProviderRelayWindowsJobs {
  private readonly held = new Map<string, HeldJob>()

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
    return this.platform === 'win32' ? (WindowsKillOnCloseJob.create() ?? 'unavailable') : null
  }

  /**
   * Holds a spawned agent's job until its relay is retired. A root the job couldn't take would
   * outlive this daemon, so it is ended instead; the returned wait is true once its whole tree is
   * proven ended, and only then may the caller refuse, so the app's own launch never runs beside
   * it. False keeps it as the chat's agent, unowned, rather than give the chat two writers.
   */
  adopt(
    relayId: string,
    job: WindowsKillOnCloseJob,
    managed: ManagedProviderProcess
  ): Promise<boolean> | null {
    if (job.unassigned) {
      job.terminate()
      return endUnowned(managed)
    }
    this.held.set(relayId, { job, exited: managed.exitPromise })
    // Something the agent started may hold its stdout open past its exit, so the chat never
    // hears the exit; ending the job releases it.
    void managed.exitPromise.then(() => {
      setTimeout(() => {
        if (this.held.get(relayId)?.job === job && this.relay(relayId)?.stdoutEnded === false) {
          job.terminate()
        }
      }, EXITED_OUTPUT_GRACE_MS).unref?.()
    })
    return null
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

/** True only once the whole tree is proven ended (taskkill's verdict) and the root's exit seen. */
async function endUnowned(managed: ManagedProviderProcess): Promise<boolean> {
  // A failed kill emits on the child before its relay listens; unheard, it would throw.
  managed.child.on('error', () => {})
  let treeEnded = false
  let rootExited = false
  const tree = managed.terminateTree().then((verdict) => {
    treeEnded = typeof verdict === 'object' && verdict?.tree === 'exited'
  })
  const rootExit = managed.exitPromise.then(() => {
    rootExited = true
  })
  await waitAtMost(Promise.all([tree, rootExit]), UNOWNED_EXIT_WAIT_MS)
  return treeEnded && rootExited
}
