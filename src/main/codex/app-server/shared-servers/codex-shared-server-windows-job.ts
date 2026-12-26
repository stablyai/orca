import { spawnProcess } from '@orca/process-host'
import type { spawnCodexAppServerConnection } from '../codex-app-server-connection'
import type { ProviderProcessSpawner } from '../../../provider-process/provider-process-spawn'
import { readWindowsProcessIdentityTableFresh } from '../../../windows/windows-process-table'
import { windowsJobObjectApi, type WindowsJobObjectApi } from '../../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../../windows/windows-kill-on-close-job'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import {
  childrenByParent,
  descendants
} from '../../../../shared/process-observation/tables/process-tree-walk'

/** Set once a shared server's tree could not be held in its job; Windows chats then keep their
 *  own server for the rest of the session, as with the setting off. */
let sharingRefused = false
/** When a check last found no native Codex to judge. One may be a crash; a second within this
 *  window turns sharing off. */
let lastInconclusiveAt: number | null = null
const INCONCLUSIVE_WINDOW_MS = 10 * 60_000

/** A shared Windows server whose tree isn't in its job; its chat falls back to its own server. */
export class CodexSharedServerUncontainedError extends Error {
  constructor() {
    super('codex shared app-server could not be held in its Windows job')
  }
}

/** One kill-on-close job per shared Windows server. Job membership survives a parent's exit, so a
 *  process a finished command left running stays a member and the server's close ends it. Children
 *  of a packaged (Microsoft Store) shell leave every job, so those it can't reach. */
export class CodexSharedServerWindowsJob {
  private constructor(
    private readonly job: WindowsKillOnCloseJob,
    private readonly readTable: typeof readWindowsProcessIdentityTableFresh,
    private readonly hasSuspendedNestedSpawn: boolean
  ) {}

  static create(
    api?: WindowsJobObjectApi | null,
    readTable = readWindowsProcessIdentityTableFresh
  ): CodexSharedServerWindowsJob | null {
    if (api === undefined && sharingRefused) {
      return null
    }
    const resolvedApi = api === undefined ? windowsJobObjectApi() : api
    const job = WindowsKillOnCloseJob.create(resolvedApi)
    const hasSuspendedNestedSpawn =
      typeof resolvedApi?.spawnSuspendedWithJobList === 'function' &&
      typeof resolvedApi.resumeSpawned === 'function' &&
      typeof resolvedApi.terminateSpawned === 'function'
    return job ? new CodexSharedServerWindowsJob(job, readTable, hasSuspendedNestedSpawn) : null
  }

  /** Starts the launcher suspended in this job when supported; otherwise assigns it right after
   *  spawn and lets holdsServer catch any race. */
  readonly spawn: ProviderProcessSpawner = (spec) => {
    if (!this.hasSuspendedNestedSpawn) {
      return this.job.spawn(spec)
    }
    try {
      return this.job.spawnContained(spec)
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        throw error
      }
      return this.job.spawn(spec)
    }
  }

  /** Prepares direct or relayed-fallback Windows job containment for one shared server start. */
  static prepareStart(
    willRelay: boolean,
    connect: typeof spawnCodexAppServerConnection,
    createJob?: () => CodexSharedServerWindowsJob | null | undefined
  ): {
    connect: typeof spawnCodexAppServerConnection
    wrapRelayed?: (
      open: typeof spawnCodexAppServerConnection
    ) => typeof spawnCodexAppServerConnection
    watchContainment: (
      server: {
        ready: Promise<void>
        readonly relay: unknown
        readonly pid: number | undefined
        readonly exited: boolean
        readonly leases: { clear(): void }
      },
      stop: () => void
    ) => Promise<void> | undefined
  } {
    if (!createJob) {
      return { connect, watchContainment: () => undefined }
    }
    let windowsJob: CodexSharedServerWindowsJob | undefined
    let clearLeases: (() => void) | undefined
    if (!willRelay) {
      const created = createJob()
      if (created === null) {
        throw new CodexSharedServerUncontainedError()
      }
      windowsJob = created
    }
    return {
      connect: windowsJob ? windowsJob.connect(connect) : connect,
      ...(willRelay
        ? {
            wrapRelayed: (open: typeof spawnCodexAppServerConnection) =>
              CodexSharedServerWindowsJob.connectFallback(
                open,
                createJob,
                (job) => {
                  windowsJob = job
                },
                () => clearLeases?.()
              )
          }
        : {}),
      watchContainment: (server, stop) => {
        if (!windowsJob && !willRelay) {
          return undefined
        }
        clearLeases = () => server.leases.clear()
        // A non-relayed Windows server its job can't hold couldn't end what chats leave running.
        // Daemon-relayed servers live in the daemon's job, so skip the in-app check when relayed.
        const held = server.ready.then(() =>
          server.relay || !windowsJob
            ? undefined
            : windowsJob.requireHolds(server.pid, () => server.exited)
        )
        held.catch(() => {
          if (!windowsJob) {
            return
          }
          // Its waiting chats leave silently: their open rejects and a fallback reuses their handlers.
          server.leases.clear()
          stop()
        })
        return held
      }
    }
  }

  /** Wraps a relayed opener so a refused relay still falls back to a job-contained spawn. */
  static connectFallback(
    open: typeof spawnCodexAppServerConnection,
    createJob: () => CodexSharedServerWindowsJob | null | undefined,
    onJob: (job: CodexSharedServerWindowsJob) => void,
    onUncontained?: () => void
  ): typeof spawnCodexAppServerConnection {
    return async (launch, handlers) => {
      let fallbackJob: CodexSharedServerWindowsJob | undefined
      const directSpawn: ProviderProcessSpawner = (spec) => {
        const created = createJob()
        if (created === null) {
          onUncontained?.()
          throw new CodexSharedServerUncontainedError()
        }
        if (!created) {
          return spawnProcess(spec)
        }
        fallbackJob = created
        onJob(created)
        return created.spawn(spec)
      }
      const connection = await open(launch, handlers, directSpawn).catch((error: unknown) => {
        fallbackJob?.terminate()
        throw error
      })
      if (fallbackJob) {
        const close = connection.close.bind(connection)
        const job = fallbackJob
        connection.close = () => close().finally(() => job.terminate())
      }
      return connection
    }
  }

  /** Opens the server with its launcher in this job, and ends the job after every close of it. */
  connect(connect: typeof spawnCodexAppServerConnection): typeof spawnCodexAppServerConnection {
    return async (launch, handlers) => {
      const connection = await connect(launch, handlers, this.spawn).catch((error: unknown) => {
        this.terminate()
        throw error
      })
      // The tree kill misses what a finished command left running; the job doesn't.
      const close = connection.close.bind(connection)
      connection.close = () => close().finally(() => this.terminate())
      return connection
    }
  }

  /** Throws unless the launcher chain down to native Codex is in the job. A chain member outside
   *  it (Codex that started before assignment, or an outer job that forbids nesting) makes this
   *  session's later Windows chats keep their own server. A server that exited meanwhile proves
   *  nothing about containment; its chats already saw the exit, so it fails as an exit. */
  async requireHolds(rootPid: number | undefined, exited: () => boolean): Promise<void> {
    const verdict = await this.holdsServer(rootPid)
    if (verdict === 'held') {
      return
    }
    if (exited()) {
      throw new Error('codex shared app-server exited before it took chats')
    }
    // Native Codex crashing before its launcher's exit is seen looks like no chain at all.
    // Monotonic, so a wall-clock change can't stretch or shrink the window.
    const now = performance.now()
    const repeated =
      lastInconclusiveAt !== null && now - lastInconclusiveAt < INCONCLUSIVE_WINDOW_MS
    if (verdict === 'inconclusive') {
      lastInconclusiveAt = now
    }
    if (verdict === 'outside' || (verdict === 'inconclusive' && repeated)) {
      sharingRefused = true
    }
    throw new CodexSharedServerUncontainedError()
  }

  private async holdsServer(
    rootPid: number | undefined
  ): Promise<'held' | 'outside' | 'inconclusive'> {
    if (rootPid === undefined) {
      return 'inconclusive'
    }
    const rows = await this.readTable().catch(() => [])
    const byPid = new Map(rows.map((row) => [row.pid, row] as const))
    const children = childrenByParent(rows.map((row) => [row.pid, row.ppid] as const))
    // Windows keeps a dead parent's pid: a child older than its "parent" belongs to an earlier one.
    const ownChild = (child: number, parent: number): boolean => {
      const childBorn = byPid.get(child)?.creationTimeMs
      const parentBorn = byPid.get(parent)?.creationTimeMs
      return childBorn === undefined || parentBorn === undefined || childBorn >= parentBorn
    }
    // The whole tree, not just the path to Codex: a launcher's other children count too.
    const tree = [rootPid, ...descendants(children, rootPid, ownChild)]
    if (!tree.some((pid) => /^codex/i.test(byPid.get(pid)?.name ?? ''))) {
      return 'inconclusive'
    }
    const members = tree.map((pid) => this.job.holds(pid))
    if (members.includes(false)) {
      return 'outside'
    }
    return members.every((member) => member === true) ? 'held' : 'inconclusive'
  }

  /** Ends every process still in the job, orphans included, and closes it. */
  terminate(): void {
    this.job.terminate()
  }
}
