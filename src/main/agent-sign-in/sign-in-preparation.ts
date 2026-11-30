import { AGENT_SIGN_IN_ERRORS } from '../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'

/** Sign-in's preparation budget and owner: the deadline, the click's cancel and settlement accounting. */
export type SignInPreparation = {
  signal: AbortSignal
  /** Monotonic (performance.now()) deadline for the whole preparation. */
  deadline: number
  /** Physical work that outlives a refused attempt holds the preparation slot until it settles. */
  track: (settled: Promise<void>) => void
}

export function signInEnvironmentError(): Error {
  return new Error(AGENT_SIGN_IN_ERRORS.shellEnvironment)
}

export function remainingMs(operation: SignInPreparation): number {
  operation.signal.throwIfAborted()
  const remaining = operation.deadline - performance.now()
  if (remaining <= 0) {
    throw signInEnvironmentError()
  }
  return remaining
}

