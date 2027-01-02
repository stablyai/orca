/** Replaces a server whose start hangs, or gave up by itself, with nobody asking. A server someone stopped stays stopped. */
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import type { KnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '#shared/errors/error-message'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { parseOrcadInstanceLockRecord } from '../../orcad/instance-lock/orcad-instance-lock-record'
import { ORCAD_NOT_PUBLISHED_MESSAGE } from '../../orcad/serve-startup/orcad-publish-deadline'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { clearFenceOfGoneDesktop } from '../activation/orcad-activation-fence-hold'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { readOrcadSlotProcess } from '../activation/orcad-interrupted-start'
import { orcadLaunchBlockedCause } from '../activation/orcad-launch-blocked'
import { isOrcadLaunchFailure } from '../activation/orcad-launch-failure'
import { orcadSlotDir, type OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import { resolveOrcadRemoteContext } from '../install/orcad-remote-context'
import { ORCAD_LOG_FILENAME, ORCAD_PID_FILENAME } from '../install/orcad-remote-host-support'
import { leaveFailedBunServer, nodeServerStillOwed } from './orcad-bun-departure'
import { orcadBoundPort } from './orcad-managed-bound-port'
import {
  getManagedOrcadCrashLoopBrake,
  wakeManagedOrcadUnlessCrashLooping
} from './orcad-managed-crash-loop'
import { onForgetManagedOrcadAutomaticFailures } from './orcad-managed-loaded-state'
import { managedOrcadSlot } from './orcad-managed-runtime-context'
import { forgetManagedOrcadServingVerdict } from './orcad-managed-serving'
import { getManagedOrcadStartListener } from './orcad-managed-start-listener'

/** The stopped server's lock can be taken over only once it is 30 s old. */
const LOCK_EXPIRY_MS = 35_000

const MAX_FAILED_STARTS = 3
// Counts until a Connect or a ready server: the brake only sees ten minutes, and no launch the host refused.
const failedStarts = new Map<string, number>()
onForgetManagedOrcadAutomaticFailures((_userDataPath, environmentId) =>
  failedStarts.delete(environmentId)
)
const startsGivenUp = (environmentId: string): boolean =>
  (failedStarts.get(environmentId) ?? 0) >= MAX_FAILED_STARTS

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

export type HungStartRecovery = {
  /** Worth a redial now: a server was started in place of the one that hung, or somebody else acted there. */
  recovered: boolean
  /** The host's version and process as last read; another answer means somebody acted there. */
  seen?: string
}

export async function recoverHungOrcadStart(input: HungStartInput): Promise<HungStartRecovery> {
  if (getManagedOrcadCrashLoopBrake().engaged(input.environment.id)) {
    return { recovered: false }
  }
  const slot = managedOrcadSlot(await contextOf(input), input.remotePort)
  const { active } = await readOrcadActivationRecord(slot)
  if (!active || slot.host.os !== 'linux') {
    return { recovered: false, seen: String(active) }
  }
  const alive = await readOrcadSlotProcess(slot, orcadSlotDir(slot, active))
  const ended = alive ? null : await readEndedStart(slot, active)
  const seen = `${active} ${alive?.pid ?? ended?.pid}`
  const left =
    (alive || ended?.gaveUp) &&
    (await leaveFailedBunServer(
      slot,
      alive
        ? { reason: 'It hung before it was ready.', silent: true, hungStartOnly: true }
        : { reason: 'It gave up before it was ready.', silent: false }
    ))
  if (left) {
    console.warn(
      `[orcad] The Bun server on ${input.target.label} ${alive ? 'hung in' : 'gave up'} its start; running the Node server.`
    )
  } else if (startsGivenUp(input.environment.id) || !(await nodeServerStillOwed(slot))) {
    return { recovered: false, seen }
  }
  // The host changed, so a start that fails now is tried again at the quick pace.
  return { recovered: await startInItsPlace(input, slot), seen: left ? 'moved' : seen }
}

/** A server that stops cleanly takes its lock away, and one killed from outside never wrote the line. */
async function readEndedStart(
  slot: OrcadSlotOptions,
  active: string
): Promise<{ pid: string; gaveUp: boolean }> {
  const inSlot = (name: string) =>
    quotePosixShell(joinRemotePath(slot.host, orcadSlotDir(slot, active), name))
  const lockFile = quotePosixShell(
    joinRemotePath(slot.host, slot.userDataDir, ORCAD_LOCK_FILE_NAME)
  )
  const output = await execCommand(
    slot.conn,
    `echo "$(cat ${inSlot(ORCAD_PID_FILENAME)})"; [ -f ${lockFile} ] || exit 0; head -c 65536 ${lockFile}; echo; ` +
      `tail -c 65536 ${inSlot(ORCAD_LOG_FILENAME)} | grep -a ${quotePosixShell(ORCAD_NOT_PUBLISHED_MESSAGE)} | tail -n 1`
  )
  const [pid = '', lock = '', line = ''] = output.split('\n').map((text) => text.trim())
  const holder = parseOrcadInstanceLockRecord(lock)
  const gaveUp =
    holder !== null &&
    String(holder.pid) === pid &&
    holder.version === active &&
    Date.parse(line.split(' ', 1)[0]) >= Date.parse(holder.acquiredAt)
  return { pid, gaveUp }
}

async function startInItsPlace(
  { environment, target, connection }: HungStartInput,
  slot: OrcadSlotOptions
): Promise<boolean> {
  const listener = getManagedOrcadStartListener()
  const start = () =>
    wakeManagedOrcadUnlessCrashLooping(
      environment.id,
      target.label,
      slot,
      () => listener?.starting(target),
      () => nodeServerStillOwed(slot)
    ).catch((error: unknown) => {
      // A lost connection says nothing about the server.
      if (connection.getState().status === 'connected') {
        failedStarts.set(environment.id, (failedStarts.get(environment.id) ?? 0) + 1)
      }
      throw error
    })
  try {
    await clearFenceOfGoneDesktop(slot)
    const wake = await start().catch(async (error: unknown) => {
      // A server that hung in its event loop kept its lock fresh: the host then refuses to launch at all.
      if (
        startsGivenUp(environment.id) ||
        (!isOrcadLaunchFailure(error) && !orcadLaunchBlockedCause(error)?.retry)
      ) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_EXPIRY_MS))
      return start()
    })
    forgetManagedOrcadServingVerdict(environment.id)
    if (wake.outcome === 'not-activated') {
      // Another desktop started or stopped it just before.
      return true
    }
    if (wake.outcome !== 'started') {
      console.warn(
        `[orcad] The Node server on ${target.label} was not started now: ${wake.outcome}.`
      )
      return false
    }
    failedStarts.delete(environment.id)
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
