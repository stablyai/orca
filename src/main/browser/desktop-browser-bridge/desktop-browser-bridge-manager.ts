import type {
  DesktopBrowserBridgeRequest,
  DesktopBrowserBridgeUnroutedReason
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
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
  /** Set when permitted and connected, but withheld because the host browses from this device. */
  unroutedReason?: DesktopBrowserBridgeUnroutedReason
}

export type DesktopBrowserBridgeManagerDeps = {
  /** Hosts with the setting enabled, SSH connected and a linked managed environment. */
  listCandidates(): DesktopBrowserBridgeCandidate[] | Promise<DesktopBrowserBridgeCandidate[]>
  /** False means unsupported; a throw means the capability could not be checked. */
  supportsBridge(
    environmentId: string,
    unroutedReason?: DesktopBrowserBridgeUnroutedReason
  ): Promise<boolean>
  subscribe(
    environmentId: string,
    unroutedReason?: DesktopBrowserBridgeUnroutedReason
  ): DesktopBrowserBridgeSubscribe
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
    const candidates = await this.deps.listCandidates()
    if (this.disposed || revision !== this.reconcileRevision) {
      return
    }
    for (const candidate of candidates) {
      wanted.set(candidate.environmentId, candidate)
    }
    for (const [environmentId, entry] of this.entries) {
      const next = wanted.get(environmentId)
      if (
        !next ||
        next.targetId !== entry.candidate.targetId ||
        next.unroutedReason !== entry.candidate.unroutedReason
      ) {
        this.detach(
          environmentId,
          next
            ? next.unroutedReason
              ? 'host browser traffic switched to this device'
              : 'host browser routing changed'
            : 'host is no longer allowed or connected'
        )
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

  isAttached(environmentId: string): boolean {
    const entry = this.entries.get(environmentId)
    return entry?.candidate.unroutedReason === undefined && entry?.connection?.ready === true
  }

  dispose(): void {
    this.disposed = true
    for (const environmentId of this.entries.keys()) {
      this.detach(environmentId, 'desktop is shutting down')
    }
  }

  private async start(environmentId: string, entry: Entry): Promise<void> {
    if (entry.starting || this.entries.get(environmentId) !== entry) {
      return
    }
    entry.starting = true
    let supported: boolean
    try {
      supported = await this.deps.supportsBridge(environmentId, entry.candidate.unroutedReason)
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
      // Unrouted status is advisory; avoid scheduling a steady-idle retry timer against older orcad.
      if (entry.candidate.unroutedReason === undefined) {
        this.scheduleRetry(environmentId, entry, UNSUPPORTED_RETRY_MS)
      }
      return
    }
    const { unroutedReason } = entry.candidate
    const connection = new DesktopBrowserBridgeConnection({
      subscribe: this.deps.subscribe(environmentId, unroutedReason),
      statusOnly: unroutedReason !== undefined,
      execute: (request, signal, hostRevoked, host) =>
        this.deps.execute(entry.candidate, request, signal, hostRevoked, host),
      onReady: () => {
        entry.failures = 0
        this.deps.log(
          unroutedReason
            ? `withheld (${unroutedReason}): host=${entry.candidate.hostLabel} env=${environmentId}`
            : `attached: host=${entry.candidate.hostLabel} env=${environmentId}`
        )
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
    const next = candidates.find(
      (candidate) =>
        candidate.environmentId === environmentId &&
        candidate.targetId === entry.candidate.targetId &&
        candidate.unroutedReason === entry.candidate.unroutedReason
    )
    if (!next) {
      const replacement = candidates.find((candidate) => candidate.environmentId === environmentId)
      this.detach(
        environmentId,
        replacement ? 'host browser routing changed' : 'host is no longer allowed or connected'
      )
      if (replacement) {
        this.reconcile()
      }
      return
    }
    entry.candidate = next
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
      connection.close()
      this.deps.log(`detached: host=${entry.candidate.hostLabel} env=${environmentId} (${reason})`)
    }
  }
}
