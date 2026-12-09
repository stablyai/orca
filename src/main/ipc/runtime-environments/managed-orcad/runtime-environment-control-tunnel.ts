import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeSshAccess } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getSshConnectionManager } from '../../../ssh/targets/ssh-target-registry'
import { recordSshSignInAwaited } from '../../../ssh/authentication/ssh-credential-decline'
import {
  isAuthError,
  isPassphraseError
} from '../../../ssh/connection/reconnect/ssh-reconnect-error-classification'
import { isSshSessionStartFailure } from '../../../ssh/connection/ssh-session-start-failure'
import { resolveManagedRuntimeEnvironment } from './runtime-environment-managed-tunnel'

/**
 * Reopen the SSH tunnel a server is reached through before its control socket dials, as its status
 * probe does: a verified server stops probing, and SSH stops redialling a lost host after a while.
 */
export async function reopenSshTunnelBeforeControlDial(
  userDataPath: string,
  environmentId: string
): Promise<void> {
  const environment = await resolveEnvironment(userDataPath, environmentId).catch(() => null)
  const access =
    environment?.connectionDependency === 'ssh-tunnel' ? getRuntimeSshAccess(environment) : null
  if (!access) {
    return
  }
  const status = getSshConnectionManager()?.getState(access.sshTargetId)?.status
  // A dial under way (the reconnect ladder's included) owns the host, and dialling would cancel it;
  // a rejected sign-in waits for the user, as the ladder does, instead of retrying into a lockout.
  if (
    status === 'connecting' ||
    status === 'deploying-relay' ||
    status === 'reconnecting' ||
    status === 'auth-failed'
  ) {
    return
  }
  try {
    await resolveManagedRuntimeEnvironment(userDataPath, environmentId)
  } catch (error) {
    // A failed dial drops its connection and so its auth-failed state; hold until the user connects.
    if (isRejectedSshSignIn(error)) {
      recordSshSignInAwaited(access.sshTargetId)
    }
    throw error
  }
}

function isRejectedSshSignIn(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if (isSshSessionStartFailure(error) && (isAuthError(error) || isPassphraseError(error))) {
    return true
  }
  // Setup steps rethrow the dial's error as their cause.
  return depth < 4 && isRejectedSshSignIn(error.cause, depth + 1)
}
