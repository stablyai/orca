/** A Bun server that keeps failing moves to its Node partner one failure before the brake stops all starts; one whose program cannot be put back moves at once. */
import { isOrcadLaunchFailure } from '../activation/orcad-launch-failure'
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import { OrcadProgramMissingError } from '../install/orcad-remote-build-hash'
import type { ManagedOrcadCrashLoopBrake } from './orcad-managed-crash-loop'

const FAILED_RUNS_BEFORE_LEAVING_BUN = 2

type FailingWake = {
  environmentId: string
  epoch: number
  hostLabel: string
  slot: OrcadSlotOptions
}

export async function wakeLeavingFailedBun<T>(
  brake: ManagedOrcadCrashLoopBrake,
  input: FailingWake,
  wake: (epoch: number) => Promise<T>
): Promise<T> {
  const { environmentId } = input
  const left = await leftFailingBunServer(brake, input)
  try {
    return await wake(left ? brake.resetEpoch(environmentId) : input.epoch)
  } catch (error) {
    const gone = error instanceof OrcadProgramMissingError ? error.repairRuledOut : null
    if (
      (gone !== null || isOrcadLaunchFailure(error)) &&
      (await leftFailingBunServer(brake, input, gone && `Its program is missing. ${gone}`))
    ) {
      return wake(brake.resetEpoch(environmentId))
    }
    throw error
  }
}

/** The failures were Bun's, so the Node server starts with a fresh budget. */
async function leftFailingBunServer(
  brake: ManagedOrcadCrashLoopBrake,
  { environmentId, hostLabel, slot }: FailingWake,
  conclusive: string | null = null
): Promise<boolean> {
  const failures = brake.recentFailures(environmentId)
  if (
    slot.host.os !== 'linux' ||
    (conclusive === null && failures < FAILED_RUNS_BEFORE_LEAVING_BUN)
  ) {
    return false
  }
  const reason =
    conclusive ??
    brake.lastFailedStartOf(environmentId) ??
    `It exited unexpectedly ${failures} times within minutes.`
  try {
    const { leaveFailedBunServer } = await import('./orcad-bun-departure')
    if (!(await leaveFailedBunServer(slot, { reason, silent: false }))) {
      return false
    }
  } catch (error) {
    console.warn(`[orcad] Could not move ${hostLabel} to its Node server:`, error)
    return false
  }
  console.warn(
    `[orcad] The Bun server on ${hostLabel} cannot run; using the Node server. ${reason}`
  )
  brake.forgetBunFailures(environmentId)
  return true
}
