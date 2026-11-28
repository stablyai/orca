import { runEveryStep } from '../../../shared/remote-runtime/run-every-step'
import type { DesktopBrowserBridgeRequest } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import {
  DesktopBrowserBridgeConnection,
  type DesktopBrowserBridgeHostChannel,
  type DesktopBrowserBridgeSubscribe
} from './desktop-browser-bridge-connection'
import type { DesktopBrowserBridgeOutcome } from './desktop-browser-bridge-executor'

export type DesktopBrowserBridgeCandidate = {
  environmentId: string
  targetId: string
  hostLabel: string
}

export type DesktopBrowserBridgeManagerDeps = {
  /** Hosts with the setting enabled, SSH connected and a linked managed environment. */
  listCandidates(): DesktopBrowserBridgeCandidate[] | Promise<DesktopBrowserBridgeCandidate[]>
  /** False means unsupported; a throw means the capability could not be checked. */
  supportsBridge(environmentId: string): Promise<boolean>
  subscribe(environmentId: string): DesktopBrowserBridgeSubscribe
  execute(
    candidate: DesktopBrowserBridgeCandidate,
    request: DesktopBrowserBridgeRequest,
    signal: AbortSignal,
    hostRevoked: AbortSignal,
    host: DesktopBrowserBridgeHostChannel
  ): Promise<DesktopBrowserBridgeOutcome>
  log(message: string): void
  setTimer?(run: () => void, delayMs: number): ReturnType<typeof setTimeout>
  clearTimer?(timer: ReturnType<typeof setTimeout>): void
}

const MIN_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000
const UNSUPPORTED_RETRY_MS = 5 * 60_000

type Entry = {
  candidate: DesktopBrowserBridgeCandidate
  connection: DesktopBrowserBridgeConnection | null
  retryTimer: ReturnType<typeof setTimeout> | null
  failures: number
  starting: boolean
}

export class DesktopBrowserBridgeManager {
  private readonly entries = new Map<string, Entry>()
  private disposed = false
  private reconcileRevision = 0
  // Removed servers by the removal count when they went: a reconcile whose listing began earlier
  // must not attach them again from its stale listing.
  private removals = 0
  private readonly removedAt = new Map<string, number>()

  constructor(private readonly deps: DesktopBrowserBridgeManagerDeps) {}

  reconcile(): void {
    const revision = ++this.reconcileRevision
    void this.reconcileCurrent(revision).catch((error: unknown) =>
      this.deps.log(`reconcile failed: ${String(error)}`)
    )
  }

  private async reconcileCurrent(revision: number): Promise<void> {
    if (this.disposed) {
      return
    }
    const wanted = new Map<string, DesktopBrowserBridgeCandidate>()
    const removalsAtListing = this.removals
    const candidates = await this.deps.listCandidates()
    if (this.disposed || revision !== this.reconcileRevision) {
      return
    }
    for (const candidate of candidates) {
      const removedAt = this.removedAt.get(candidate.environmentId)
      if (removedAt === undefined || removedAt <= removalsAtListing) {
        wanted.set(candidate.environmentId, candidate)
      }
    }
    // A listing that began after a removal already reflects it; its fence is no longer needed.
    for (const [environmentId, removedAt] of this.removedAt) {
      if (removedAt <= removalsAtListing) {
        this.removedAt.delete(environmentId)
      }
    }
    for (const [environmentId, entry] of Array.from(this.entries)) {
      const next = wanted.get(environmentId)
      if (!next || next.targetId !== entry.candidate.targetId) {
        try {
          this.detach(environmentId, 'host is no longer allowed or connected')
        } catch (error) {
          this.deps.log(`detach failed: env=${environmentId} (${String(error)})`)
        }
      } else {
        entry.candidate = next
      }
    }
    for (const [environmentId, candidate] of wanted) {
      if (!this.entries.has(environmentId)) {
        const entry: Entry = {
          candidate,
          connection: null,
          retryTimer: null,
          failures: 0,
          starting: false
        }
        this.entries.set(environmentId, entry)
        void this.start(environmentId, entry)
      }
    }
  }

  resetEnvironment(environmentId: string): void {
    this.detach(environmentId, 'environment transport was retired')
    this.reconcile()
  }

  /** Removed servers only detach: they are no longer candidates, so nothing needs reconciling. */
  detachEnvironments(environmentIds: ReadonlySet<string>): void {
    // Each server on its own; a failed close keeps its entry for the removal watch's retry.
    runEveryStep(
      Array.from(environmentIds, (environmentId) => () => {
        this.removedAt.set(environmentId, ++this.removals)
        this.detach(environmentId, 'environment was removed')
      })
    )
  }

  isAttached(environmentId: string): boolean {
    return this.entries.get(environmentId)?.connection?.ready === true
  }

  dispose(): void {
    this.disposed = true
    for (const environmentId of Array.from(this.entries.keys())) {
      try {
        this.detach(environmentId, 'desktop is shutting down')
      } catch (error) {
        this.deps.log(`detach failed during shutdown: env=${environmentId} (${String(error)})`)
      }
    }
  }

  private async start(environmentId: string, entry: Entry): Promise<void> {
    if (entry.starting || this.entries.get(environmentId) !== entry) {
      return
    }
    entry.starting = true
    let supported: boolean
    try {
      supported = await this.deps.supportsBridge(environmentId)
    } catch (error) {
      // A failed capability request does not prove the server lacks support.
      if (this.entries.get(environmentId) === entry) {
        this.retryAfterFailure(environmentId, entry, error)
      }
      return
    } finally {
      entry.starting = false
    }
    if (this.entries.get(environmentId) !== entry) {
      return
    }
    if (!supported) {
      this.scheduleRetry(environmentId, entry, UNSUPPORTED_RETRY_MS)
      return
    }
    const connection = new DesktopBrowserBridgeConnection({
      subscribe: this.deps.subscribe(environmentId),
      execute: (request, signal, hostRevoked, host) =>
        this.deps.execute(entry.candidate, request, signal, hostRevoked, host),
      onReady: () => {
        entry.failures = 0
        this.deps.log(`attached: host=${entry.candidate.hostLabel} env=${environmentId}`)
      },
      onLost: (error) => {
        if (entry.connection !== connection) {
          return
        }
        entry.connection = null
        this.retryAfterFailure(environmentId, entry, error)
      }
    })
    entry.connection = connection
    await connection.start()
  }

  private retryAfterFailure(environmentId: string, entry: Entry, error: unknown): void {
    entry.failures += 1
    const message = error instanceof Error ? error.message : String(error)
    this.deps.log(`lost: host=${entry.candidate.hostLabel} env=${environmentId} (${message})`)
    this.scheduleRetry(
      environmentId,
      entry,
      Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** Math.min(entry.failures - 1, 5))
    )
  }

  private scheduleRetry(environmentId: string, entry: Entry, delayMs: number): void {
    if (this.disposed || this.entries.get(environmentId) !== entry || entry.retryTimer) {
      return
    }
    const setTimer = this.deps.setTimer ?? ((run, ms) => setTimeout(run, ms))
    entry.retryTimer = setTimer(() => {
      void this.retryCurrent(environmentId, entry).catch((error: unknown) =>
        this.retryAfterFailure(environmentId, entry, error)
      )
    }, delayMs)
    entry.retryTimer.unref?.()
  }

  private async retryCurrent(environmentId: string, entry: Entry): Promise<void> {
    entry.retryTimer = null
    // Settings or connection state may have changed during backoff.
    const candidates = await this.deps.listCandidates()
    if (this.disposed || this.entries.get(environmentId) !== entry) {
      return
    }
    const stillWanted = candidates.some((candidate) => candidate.environmentId === environmentId)
    if (!stillWanted) {
      this.detach(environmentId, 'host is no longer allowed or connected')
      return
    }
    void this.start(environmentId, entry)
  }

  private detach(environmentId: string, reason: string): void {
    const entry = this.entries.get(environmentId)
    if (!entry) {
      return
    }
    this.entries.delete(environmentId)
    if (entry.retryTimer) {
      ;(this.deps.clearTimer ?? clearTimeout)(entry.retryTimer)
      entry.retryTimer = null
    }
    const connection = entry.connection
    entry.connection = null
    if (connection) {
      try {
        connection.close()
      } catch (error) {
        entry.connection = connection
        if (!this.entries.has(environmentId)) {
          this.entries.set(environmentId, entry)
        }
        throw error
      }
      this.deps.log(`detached: host=${entry.candidate.hostLabel} env=${environmentId} (${reason})`)
    }
  }
}
