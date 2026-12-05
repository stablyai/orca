import { announceStartupFailure, type SessionKey } from './lsp-session-host'
import type { ManagedSession } from './lsp-session-types'
import type { LspStartupFailure, LspStartupFailureTracker } from './lsp-startup-failure'

/** Tears down retired sessions and keeps a replacement under the same key waiting for the verdict. */
export class LspSessionRetirement {
  private readonly retiring = new WeakMap<ManagedSession, Promise<LspStartupFailure | null>>()
  private readonly inFlight = new Map<SessionKey, Promise<void>>()

  constructor(
    private readonly startupFailures: LspStartupFailureTracker,
    private readonly isShuttingDown: () => boolean
  ) {}

  pending(key: SessionKey): Promise<void> | undefined {
    return this.inFlight.get(key)
  }

  /** Hands every in-flight teardown to shutdown and forgets them. */
  drain(): Promise<void>[] {
    const inFlight = Array.from(this.inFlight.values())
    this.inFlight.clear()
    return inFlight
  }

  /** Registered before anything yields, so a replacement under the same key waits for the verdict. */
  track(entry: ManagedSession): Promise<void> {
    const disposing = this.retire(entry)
      .then(() => undefined)
      .finally(() => {
        if (this.inFlight.get(entry.key) === disposing) {
          this.inFlight.delete(entry.key)
        }
      })
    this.inFlight.set(entry.key, disposing)
    return disposing
  }

  /** Once per session, so a late failure cannot block the server again after a retry. */
  retire(entry: ManagedSession): Promise<LspStartupFailure | null> {
    let retiring = this.retiring.get(entry)
    if (!retiring) {
      retiring = this.disposeAndRecord(entry)
      this.retiring.set(entry, retiring)
    }
    return retiring
  }

  /** An unverified teardown blocks this server for the worktree until a retry, so no replacement
   *  shares workspace data with a process that may have survived. */
  private async disposeAndRecord(entry: ManagedSession): Promise<LspStartupFailure | null> {
    const result = await entry.session.dispose().catch(() => 'unverified')
    if (result !== 'unverified' || this.isShuttingDown()) {
      return null
    }
    const failure = this.startupFailures.recordUnverifiedTeardown(entry.server, entry.worktreePath)
    announceStartupFailure(entry, failure)
    return failure
  }
}
