/** Replaces a server that hangs in its start with nobody asking. A server that is not running stays as it is. */
import type { KnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '#shared/errors/error-message'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { readOrcadSlotProcess } from '../activation/orcad-interrupted-start'
import { orcadLaunchBlockedCause } from '../activation/orcad-launch-blocked'
import { isOrcadLaunchFailure } from '../activation/orcad-launch-failure'
import { orcadSlotDir, type OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import { resolveOrcadRemoteContext } from '../install/orcad-remote-context'
import { leaveFailedBunServer } from './orcad-bun-departure'
import { orcadBoundPort } from './orcad-managed-bound-port'
import {
  getManagedOrcadCrashLoopBrake,
  wakeManagedOrcadUnlessCrashLooping
} from './orcad-managed-crash-loop'
import { managedOrcadSlot } from './orcad-managed-runtime-context'
import { forgetManagedOrcadServingVerdict } from './orcad-managed-serving'
import { getManagedOrcadStartListener } from './orcad-managed-start-listener'

/** The stopped server's lock can be taken over only once it is 30 s old. */
const LOCK_EXPIRY_MS = 35_000

type HungStartInput = {
  environment: KnownRuntimeEnvironment
  target: SshTarget
  connection: SshConnection
  remotePort: number
}

// Found once per SSH connection, so a retry costs a stopped host two small reads.
const contexts = new WeakMap<
  SshConnection,
  { generation: number; context: ReturnType<typeof resolveOrcadRemoteContext> }
>()

function contextOf({ target, connection }: HungStartInput) {
  const generation = connection.getConnectGeneration()
  const known = contexts.get(connection)
  if (known?.generation === generation) {
    return known.context
  }
  const context = resolveOrcadRemoteContext(target, connection)
  contexts.set(connection, { generation, context })
  context.catch(() => contexts.delete(connection))
  return context
}

/** True once the host runs a server again in place of the one that hung. */
export async function recoverHungOrcadStart(input: HungStartInput): Promise<boolean> {
  if (getManagedOrcadCrashLoopBrake().engaged(input.environment.id)) {
    return false
  }
  const slot = managedOrcadSlot(await contextOf(input), input.remotePort)
  const { active } = await readOrcadActivationRecord(slot)
  if (!active || !(await readOrcadSlotProcess(slot, orcadSlotDir(slot, active)))) {
    return false
  }
  const left = await leaveFailedBunServer(slot, {
    reason: 'It hung before it was ready.',
    silent: true,
    hungStartOnly: true
  })
  if (!left) {
    return false
  }
  console.warn(
    `[orcad] The Bun server on ${input.target.label} hung in its start; running the Node server.`
  )
  return startInItsPlace(input, slot)
}

async function startInItsPlace(
  { environment, target }: HungStartInput,
  slot: OrcadSlotOptions
): Promise<boolean> {
  const listener = getManagedOrcadStartListener()
  const start = () =>
    wakeManagedOrcadUnlessCrashLooping(environment.id, target.label, slot, () =>
      listener?.starting(target)
    )
  try {
    const wake = await start().catch(async (error: unknown) => {
      // A server that hung in its event loop kept its lock fresh: the host then refuses to launch at all.
      if (!isOrcadLaunchFailure(error) && !orcadLaunchBlockedCause(error)?.retry) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_EXPIRY_MS))
      return start()
    })
    forgetManagedOrcadServingVerdict(environment.id)
    if (wake.outcome !== 'started') {
      return wake.outcome === 'serving'
    }
    listener?.settled(target, environment.id, {
      state: 'started',
      boundPort: orcadBoundPort(wake.readiness)
    })
    return true
  } catch (error) {
    listener?.settled(target, environment.id, {
      state: 'unverifiable',
      detail: errorMessage(error)
    })
    throw error
  }
}
