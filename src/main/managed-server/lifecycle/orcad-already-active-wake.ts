import { orcadRecoveryRefusalError } from '../activation/orcad-launch-blocked'
import { OrcadCrashLoopError, wakeManagedOrcadUnlessCrashLooping } from './orcad-managed-crash-loop'
import { wakeStoppedManagedOrcad } from './orcad-managed-wake'
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import { refreshManagedOrcadSshAuthSock } from '../install/launch/orcad-ssh-auth-sock'

/** Already-active deploys launch nothing; wake that slot only on proven exit, including after reboot. Return whether it was started. */
export async function wakeAlreadyActiveOrcad(
  options: OrcadSlotOptions,
  /** SSH-managed hosts share the crash-loop brake with every other automatic wake. */
  managed?: { environmentId: string; hostLabel: string }
): Promise<boolean> {
  const wake = managed
    ? await wakeManagedOrcadUnlessCrashLooping(managed.environmentId, managed.hostLabel, options)
    : await wakeStoppedManagedOrcad(options)
  if (wake.outcome === 'crash-loop') {
    throw new OrcadCrashLoopError(wake.detail)
  }
  if (wake.outcome === 'recovery-refused') {
    throw orcadRecoveryRefusalError(wake)
  }
  if (wake.outcome === 'serving') {
    await refreshManagedOrcadSshAuthSock({
      connection: options.conn,
      host: options.host,
      userDataDir: options.userDataDir,
      signal: options.signal
    })
  }
  return wake.outcome === 'started'
}
