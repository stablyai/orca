import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'

/** Recorded as up, but its host stopped answering. */
const RECOVERABLE_STATUSES: ReadonlySet<EphemeralVmRuntimeRecord['status']> = new Set([
  'running',
  'suspend_failed'
])

type RecipeVmContactEvidence = {
  readSshStatus: (targetId: string) => SshConnectionStatus | undefined
  /** Every contact with the paired server failed for minutes, it is not ready now, and the user
   *  did not disconnect it. */
  isServerContactLost: (environmentId: string) => boolean
}

export function hasLostRecipeVmSshContact(
  runtime: Pick<EphemeralVmRuntimeRecord, 'status' | 'connectionMode' | 'sshTargetId'>,
  readSshStatus: RecipeVmContactEvidence['readSshStatus']
): boolean {
  return (
    runtime.connectionMode === 'ssh' &&
    RECOVERABLE_STATUSES.has(runtime.status) &&
    runtime.sshTargetId !== undefined &&
    readSshStatus(runtime.sshTargetId) === 'reconnection-failed'
  )
}

/**
 * A VM recorded as up whose host Orca gave up reaching, so the provider likely stopped or
 * reclaimed it on its own (#34089). The recipe's resume is then what brings it back.
 * - SSH: the reconnect ladder spent every attempt, minutes of failures.
 * - Orca server: every health probe and control-socket reconnect failed for minutes.
 * A blip, a reconnect still under way, a host the user disconnected or one never dialed this
 * session is not evidence, and is left to the normal reconnects. Nothing here dials: the
 * evidence comes from dials Orca already makes, and none are made to a VM the user suspended.
 */
export function isRecipeVmLostContact(
  runtime: Pick<
    EphemeralVmRuntimeRecord,
    'status' | 'connectionMode' | 'sshTargetId' | 'runtimeEnvironmentId'
  >,
  evidence: RecipeVmContactEvidence
): boolean {
  if (runtime.connectionMode === 'ssh') {
    return hasLostRecipeVmSshContact(runtime, evidence.readSshStatus)
  }
  return (
    runtime.connectionMode === 'orca-server' &&
    RECOVERABLE_STATUSES.has(runtime.status) &&
    runtime.runtimeEnvironmentId !== undefined &&
    evidence.isServerContactLost(runtime.runtimeEnvironmentId)
  )
}
