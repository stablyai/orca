import { AGENT_SIGN_IN_ERRORS } from '../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import type { SignInPreparation } from './sign-in-preparation'

function isShellEnvironmentError(error: unknown): boolean {
  return error instanceof Error && error.message === AGENT_SIGN_IN_ERRORS.shellEnvironment
}

/** Sign-in's whole preparation budget, from the click to the spawn request. */
export const SIGN_IN_PREPARATION_DEADLINE_MS = 5_000

/**
 * One sign-in preparation per host and no queue: a click while one is held is told it's busy.
 * The slot is held until every physical operation the preparation issued has settled (a probe's
 * pipes closed, a registry query reaped), not just until its caller gave up.
 */
export class SignInPreparationSlot {
  private held = false

  async run<T>(
    callerSignal: AbortSignal | undefined,
    prepare: (op: SignInPreparation) => Promise<T>
  ): Promise<T> {
    if (this.held) {
      throw new Error(AGENT_SIGN_IN_ERRORS.busy)
    }
    this.held = true
    const issued: Promise<void>[] = []
    const expiry = new AbortController()
    const timer = setTimeout(
      () => expiry.abort(new Error(AGENT_SIGN_IN_ERRORS.expired)),
      SIGN_IN_PREPARATION_DEADLINE_MS
    )
    const signal = callerSignal ? AbortSignal.any([callerSignal, expiry.signal]) : expiry.signal
    const operation: SignInPreparation = {
      signal,
      deadline: performance.now() + SIGN_IN_PREPARATION_DEADLINE_MS,
      track: (settled) => {
        issued.push(settled)
      }
    }
    try {
      return await prepare(operation)
    } catch (error) {
      // The real cause names it: the shell read keeps its own message; any other expiry is time.
      const expired = expiry.signal.aborted && !callerSignal?.aborted
      throw expired && !isShellEnvironmentError(error)
        ? new Error(AGENT_SIGN_IN_ERRORS.expired)
        : error
    } finally {
      clearTimeout(timer)
      // Issued work stays charged until it settles; no credit is returned early.
      void Promise.allSettled(issued).then(() => {
        this.held = false
      })
    }
  }
}
