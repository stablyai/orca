import { MOBILE_RELAY_CLOSE_CODE } from '../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'

// Only a relay-hello refusal is the relay's verdict on a credential; a bare 4401
// close also covers a first-frame timeout, which proves nothing about it.
export function isExplicitCredentialRejection(error: unknown): boolean {
  return (
    error instanceof RelayOuterError &&
    error.rejectedByRelayHello &&
    error.code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL
  )
}

// A 4404 comes after the cell accepted the credential: the desktop is offline, the token is fine.
export function isRelayHostOffline(error: unknown): boolean {
  return error instanceof RelayOuterError && error.code === MOBILE_RELAY_CLOSE_CODE.HOST_OFFLINE
}

// 1001 ("going away") is no verdict on this phone: a server restart sends it, and some mobile
// WebSocket stacks report it for any stream end. Either way it earns one quick redial, not a refusal.
export function isRelayGoingAway(error: unknown): boolean {
  return error instanceof RelayOuterError && !error.rejectedByRelayHello && error.code === 1001
}

export const FOREGROUND_IMMEDIATE_REDIAL_WINDOW_MS = 5_000

// First drop of a retained Relay right after foreground return is usually an OS-killed background socket.
export function isTransportDropEligibleForImmediateRedial(args: {
  failure: Error
  isAuthError: boolean
  retryAfterMs: number
  lastForegroundReturnAt: number | null
  now: number
  failureCount: number
  hasRecoveryGate: boolean
}): boolean {
  return (
    args.lastForegroundReturnAt !== null &&
    args.now - args.lastForegroundReturnAt <= FOREGROUND_IMMEDIATE_REDIAL_WINDOW_MS &&
    args.failureCount === 0 &&
    !args.hasRecoveryGate &&
    !isRelayHostOffline(args.failure) &&
    !isExplicitCredentialRejection(args.failure) &&
    !args.isAuthError &&
    args.retryAfterMs === 0
  )
}

export function shouldStayInRecoveryGate(
  recoveryGate: 'external-signal' | 'fresh-credential' | null,
  hostOffline: boolean,
  credentialRejected: boolean
): boolean {
  return (
    (recoveryGate === 'fresh-credential' && !hostOffline) ||
    (recoveryGate === 'external-signal' && !credentialRejected)
  )
}

export function nextRecoveryGateForFailure(
  isAuthError: boolean,
  credentialRejected: boolean
): 'external-signal' | 'fresh-credential' | null {
  if (isAuthError) {
    return 'external-signal'
  }
  if (credentialRejected) {
    return 'fresh-credential'
  }
  return null
}

export function evaluateRelayRecoveryDeferral(args: {
  recoveryGate: 'external-signal' | 'fresh-credential' | null
  takeGatePass: () => boolean
  scheduleGate: () => void
  remainingGateMs: () => number
  isPaused: () => boolean
  now: number
  nextAttemptAt: number
  scheduleCooldown: () => void
}): {
  reason: 'external-signal' | 'fresh-credential' | 'cooldown' | 'unheld'
  remainingMs: number
} | null {
  if (args.recoveryGate) {
    if (args.takeGatePass()) {
      return null
    }
    args.scheduleGate()
    return { reason: args.recoveryGate, remainingMs: args.remainingGateMs() }
  }
  if (args.isPaused()) {
    return { reason: 'unheld', remainingMs: 0 }
  }
  if (args.now < args.nextAttemptAt) {
    args.scheduleCooldown()
    return { reason: 'cooldown', remainingMs: args.nextAttemptAt - args.now }
  }
  return null
}

type RelayCredentialLease = { expiresAt: number; version: number }

export class RelayCredentialEligibility {
  private readonly rejectedVersions = new Set<number>()

  constructor(private readonly now: () => number) {}

  hasRejected(): boolean {
    return this.rejectedVersions.size > 0
  }

  clearRejected(): void {
    this.rejectedVersions.clear()
  }

  isRejected(version: number): boolean {
    return this.rejectedVersions.has(version)
  }

  recordRejected(version: number): void {
    this.rejectedVersions.add(version)
  }

  hasDialable(...credentials: (RelayCredentialLease | null | undefined)[]): boolean {
    return credentials.some((credential) => this.isDialable(credential))
  }

  eligible<T extends RelayCredentialLease>(...credentials: (T | null | undefined)[]): T[] {
    return credentials.filter((credential): credential is T => this.isDialable(credential))
  }

  private isDialable<T extends RelayCredentialLease>(
    credential: T | null | undefined
  ): credential is T {
    return Boolean(
      credential &&
      credential.expiresAt > this.now() &&
      !this.rejectedVersions.has(credential.version)
    )
  }
}
