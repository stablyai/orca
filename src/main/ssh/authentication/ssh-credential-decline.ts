import { sshHoldsChanged } from '../application/ssh-holds-changed'
import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import {
  SSH_SIGN_IN_AWAITED_SUFFIX,
  SSH_SIGN_IN_CANCELLED_SUFFIX
} from '#shared/remote-runtime/ssh/ssh-sign-in-required-copy'

/** Suppress automatic prompts after decline until explicit connect; background status/tunnels/reconnects would otherwise reopen the modal repeatedly. */
// The declining attempt may try other methods; only later attempts are barred. awaitingSignIn records credentials not yet supplied this launch.
type SshCredentialDecline = { attempt: AbortSignal | undefined; awaitingSignIn: boolean }
const declinedTargets = new Map<string, SshCredentialDecline>()

export function declinedSshSignIns(): { id: string; awaitingSignIn: boolean }[] {
  return Array.from(declinedTargets, ([id, { awaitingSignIn }]) => ({ id, awaitingSignIn }))
}

export function recordSshCredentialDeclined(targetId: string, attempt?: AbortSignal): void {
  declinedTargets.set(targetId, { attempt, awaitingSignIn: false })
  sshHoldsChanged()
}

/** Background reconnect waits for the user: at launch, or once the host refused the user's askpass helper during sign-in. */
export function recordSshSignInAwaited(targetId: string, attempt?: AbortSignal): void {
  if (!declinedTargets.has(targetId)) {
    declinedTargets.set(targetId, { attempt, awaitingSignIn: true })
    sshHoldsChanged()
  }
}

/** Omit `attempt` to ask whether a new connect may be started at all. */
export function isSshCredentialDeclined(targetId: string, attempt?: AbortSignal): boolean {
  const decline = declinedTargets.get(targetId)
  if (!decline) {
    return false
  }
  return attempt === undefined || decline.attempt !== attempt
}

/** Only an explicit user connect, or a sign-in that succeeded anyway, may lift a decline. */
export function clearSshCredentialDeclined(targetId: string): void {
  if (declinedTargets.delete(targetId)) {
    sshHoldsChanged()
  }
}

/** Explicit managed-server connect also signs into its SSH host. */
export function clearSshCredentialDeclinedForEnvironment(
  environment: Pick<KnownRuntimeEnvironment, 'orcadDeployment' | 'sshAccess'>
): void {
  const targetId = getRuntimeSshAccess(environment)?.sshTargetId
  if (targetId) {
    clearSshCredentialDeclined(targetId)
  }
}

/** Classify as needs-sign-in, never a transient reconnect failure. */
export function createSshCredentialDeclinedError(targetId: string, label: string): Error {
  const message =
    declinedTargets.get(targetId)?.awaitingSignIn === true
      ? `${label} ${SSH_SIGN_IN_AWAITED_SUFFIX}`
      : `SSH sign-in for ${label} ${SSH_SIGN_IN_CANCELLED_SUFFIX}`
  return Object.assign(new Error(message), { level: 'client-authentication' })
}

/** The terminal knows a pending sign-in by how this message ends, so nothing may be added to it. */
export function isSshCredentialDeclinedError(error: Error): boolean {
  return (
    error.message.endsWith(SSH_SIGN_IN_AWAITED_SUFFIX) ||
    error.message.endsWith(SSH_SIGN_IN_CANCELLED_SUFFIX)
  )
}
