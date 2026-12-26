import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import {
  classifyTerminalCreationFailure,
  terminalExitError
} from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { PtyRegistrationClaim } from '../records/runtime-terminal-state-records'
import type { PtyLiveness } from './pty-liveness'

/** Holds each spawn's claim to its PTY id until registration, so an exit in between is not lost. */
export class PtyRegistrationClaims {
  // The candidate receipt owns its exit evidence until publication or cancellation.
  private readonly claims = new Map<string, PtyRegistrationClaim>()

  constructor(private readonly liveness: PtyLiveness) {}

  get(ptyId: string): PtyRegistrationClaim | undefined {
    return this.claims.get(ptyId)
  }

  isPending(ptyId: string): boolean {
    return this.claims.has(ptyId)
  }

  /** The provider announced a process before any claim named it. */
  noteSpawned(ptyId: string, incarnationId?: PtyIncarnationId): void {
    // Why: surface absence cannot distinguish an in-flight admission from a completed headless lifecycle.
    const pending = this.claims.get(ptyId)
    if (pending && (pending.incarnationId === null || pending.incarnationId === incarnationId)) {
      pending.incarnationId = incarnationId ?? null
    } else {
      this.claims.set(ptyId, {
        incarnationId: incarnationId ?? null,
        exitedIncarnations: new Set()
      })
    }
  }

  /** The pane registered this process: its claim is spent unless it names another. */
  settle(ptyId: string, incarnationId?: PtyIncarnationId): void {
    const pendingIncarnation = this.claims.get(ptyId)?.incarnationId
    if (
      pendingIncarnation === null ||
      pendingIncarnation === undefined ||
      incarnationId === undefined ||
      pendingIncarnation === incarnationId
    ) {
      this.claims.delete(ptyId)
    }
  }

  begin(ptyId: string, incarnationId?: PtyIncarnationId): PtyRegistrationClaim {
    const claim: PtyRegistrationClaim = {
      incarnationId: incarnationId ?? null,
      exitedIncarnations: new Set()
    }
    this.claims.set(ptyId, claim)
    return claim
  }

  narrow(ptyId: string, claim: PtyRegistrationClaim, incarnationId?: PtyIncarnationId): boolean {
    if (this.claims.get(ptyId) !== claim) {
      return false
    }
    claim.incarnationId = incarnationId ?? null
    return true
  }

  cancel(ptyId: string, incarnationId?: PtyIncarnationId, claim?: PtyRegistrationClaim): void {
    const pending = this.claims.get(ptyId)
    if (
      !pending ||
      (claim !== undefined && pending !== claim) ||
      (pending.incarnationId !== null &&
        incarnationId !== undefined &&
        pending.incarnationId !== incarnationId)
    ) {
      return
    }
    this.claims.delete(ptyId)
  }

  releaseRejected(ptyId: string, candidateIncarnation?: PtyIncarnationId): void {
    const pending = this.claims.get(ptyId)
    if (pending?.exitedIncarnations.size) {
      this.cancel(ptyId, candidateIncarnation, pending)
    }
  }

  assertCreatedAllowed(result: PtySpawnResult): void {
    const { id: ptyId, incarnationId } = result
    try {
      this.assertNotExited(ptyId, incarnationId)
    } catch (error) {
      if (error instanceof Error && error.message === 'agent_session_exited_during_start') {
        this.releaseRejected(ptyId, incarnationId)
      }
      throw classifyTerminalCreationFailure(error, result)
    }
  }

  assertNotExited(ptyId: string, candidateIncarnation?: PtyIncarnationId): void {
    const exits = this.claims.get(ptyId)?.exitedIncarnations
    if (
      exits?.size &&
      (candidateIncarnation === undefined || exits.has(null) || exits.has(candidateIncarnation))
    ) {
      const verdict = this.liveness.verdict(ptyId)
      const cause =
        candidateIncarnation !== undefined &&
        verdict?.status === 'exited' &&
        verdict.incarnationId === candidateIncarnation
          ? verdict.cause
          : undefined
      throw terminalExitError('agent_session_exited_during_start', cause, candidateIncarnation)
    }
  }
}
