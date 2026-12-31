import { OrcadActiveReadinessError } from '../../managed-server/activation/orcad-active-readiness'
import type { OrcadSlotOptions } from '../../managed-server/activation/orcad-recovery-slot'
import { wakeAlreadyActiveOrcad } from '../../managed-server/lifecycle/orcad-already-active-wake'
import { WslDistroNotRunningError } from './connection/wsl-orcad-connection-errors'
import type { WslOrcadDeployOptions } from './wsl-orcad-launch-contract'

/** Probes a slot this connect did not start itself, starting it first if it stopped. */
export async function wakeThenProbeWslOrcad<T>(
  { slot, distro, woken }: { slot: OrcadSlotOptions; distro: string; woken: boolean },
  { requireRunning }: Pick<WslOrcadDeployOptions, 'requireRunning'>,
  probe: () => Promise<T>
): Promise<T> {
  // A stopped distro ended the active slot with it; the one-fence deploy already woke it.
  await (woken ? null : wakeAlreadyActiveOrcad(slot))
  // Why once more: on a distro still booting, the orcad the wake saw serving can exit before
  // the probe; that is a stopped slot to start, not a failed connect.
  return probe().catch(async (error: unknown) => {
    if (!(error instanceof OrcadActiveReadinessError) || error.verdict !== 'exited') {
      throw error
    }
    // A `wsl --shutdown` during a no-boot connect must not be undone by this second wake.
    if (requireRunning && !(await requireRunning())) {
      throw new WslDistroNotRunningError(distro)
    }
    await wakeAlreadyActiveOrcad(slot)
    return probe()
  })
}
