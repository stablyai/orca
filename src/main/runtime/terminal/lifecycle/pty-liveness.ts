import { isSuccessor, type PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'

type TrackedPtyLiveness = { verdict: PtyLivenessVerdict; observedAt: number }

type PtyLivenessHost = {
  hasPane(ptyId: string): boolean
  /** Contact is back: ask again whether the agent a hook reported still runs. */
  recheckAgentPresence(ptyId: string): Promise<unknown>
  /** Called while the exit verdict still stands: a new process now runs under this id. */
  exitedPtyReplaced(ptyId: string): void
  /** The verdict changed kind, such as live to unverifiable. */
  statusChanged(ptyId: string): void
}

// Orphaned verdicts are bounded; active PTYs retain theirs until new evidence resolves them.
const MAX_TRACKED_PTY_LIVENESS_VERDICTS = 256

/** What the host last proved about each PTY's process: running, ended, or out of contact. */
export class PtyLiveness {
  private readonly verdicts = new Map<string, TrackedPtyLiveness>()
  private observations = 0

  constructor(
    private readonly identity: TerminalIdentitySource,
    private readonly host: PtyLivenessHost
  ) {}

  /** The newest observation's number: evidence gathered from now on is later than it. */
  get observationSequence(): number {
    return this.observations
  }

  tracked(ptyId: string): TrackedPtyLiveness | undefined {
    return this.verdicts.get(ptyId)
  }

  /** Null means no defensible claim, never proof of death. Kill authorization fails closed; recovery instead refuses positive live/unverifiable verdicts. */
  verdict(ptyId: string): PtyLivenessVerdict | null {
    return this.verdicts.get(ptyId)?.verdict ?? null
  }

  /** Lost host contact never proves exit, nor revokes a certified one unless a successor lost it. */
  markUnverifiable(ptyId: string, reason: string, incarnationId?: PtyIncarnationId | null): void {
    const current = this.verdict(ptyId)
    const exitStands =
      current?.status === 'exited' && !isSuccessor(current.incarnationId, incarnationId)
    this.remember(ptyId, exitStands ? current : { status: 'unverifiable', reason })
  }

  /** Fence positive host observations by sequence so slow inventory cannot overwrite newer lost-contact evidence. */
  markLive(ptyId: string, observedNoLaterThan?: number): void {
    const tracked = this.verdicts.get(ptyId)
    if (observedNoLaterThan !== undefined && tracked && tracked.observedAt > observedNoLaterThan) {
      return
    }
    if (tracked?.verdict.status === 'unverifiable') {
      void this.host.recheckAgentPresence(ptyId)
    }
    if (tracked?.verdict.status === 'exited') {
      this.host.exitedPtyReplaced(ptyId)
    }
    this.remember(ptyId, { status: 'live', ptyIds: [ptyId] })
  }

  remember(ptyId: string, verdict: PtyLivenessVerdict): void {
    const before = this.verdict(ptyId)?.status
    this.record(ptyId, verdict)
    // An inventory sweep re-confirms every PTY; only a changed verdict is news.
    if (before !== verdict.status) {
      this.host.statusChanged(ptyId)
    }
  }

  private record(ptyId: string, verdict: PtyLivenessVerdict): void {
    // Retain certified exits against weak observations; only host-delivered exit evidence may establish exited (docs/agents-md-refs/ssh-execution-boundary.md).
    this.verdicts.delete(ptyId)
    this.observations += 1
    this.verdicts.set(ptyId, {
      verdict,
      observedAt: this.observations
    })
    this.identity.handleTouches.touchPty(ptyId)
    while (this.verdicts.size > MAX_TRACKED_PTY_LIVENESS_VERDICTS) {
      let oldestOrphaned: string | null = null
      for (const candidate of this.verdicts.keys()) {
        if (
          !this.identity.ptys.has(candidate) &&
          !this.identity.reverse.has(candidate) &&
          !this.host.hasPane(candidate)
        ) {
          oldestOrphaned = candidate
          break
        }
      }
      if (!oldestOrphaned) {
        return
      }
      if (this.verdicts.delete(oldestOrphaned)) {
        this.identity.handleTouches.touchPty(oldestOrphaned)
      }
    }
  }

  forgetUnlessExited(ptyId: string, observedNoLaterThan?: number): void {
    const tracked = this.verdicts.get(ptyId)
    // An inventory's weak absence cannot revoke an earlier host-certified exit.
    if (tracked?.verdict.status === 'exited') {
      return
    }
    if (observedNoLaterThan !== undefined && tracked && tracked.observedAt > observedNoLaterThan) {
      return
    }
    this.forget(ptyId)
  }

  /** A new process under this id: what was known of the last one says nothing about it. */
  forget(ptyId: string): void {
    if (this.verdict(ptyId)?.status === 'exited') {
      this.host.exitedPtyReplaced(ptyId)
    }
    if (this.verdicts.delete(ptyId)) {
      this.identity.handleTouches.touchPty(ptyId)
    }
  }
}
