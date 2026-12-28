/** Open a temporary bridge for incumbent census before activation. Unproven state is unverifiable, never zero; WSL has no standing deploy tunnel. */
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { ORCAD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  type OrcadTerminalCensus,
  UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { ServeReadiness } from '../../server/serve-readiness'
import { probeActiveOrcadReadiness } from '../../managed-server/activation/orcad-active-readiness'
import { orcadBoundPort } from '../../managed-server/lifecycle/orcad-managed-bound-port'
import { managedOrcadInstallDir } from '../../managed-server/lifecycle/orcad-managed-runtime-context'
import { wakeStoppedManagedOrcad } from '../../managed-server/lifecycle/orcad-managed-wake'
import type { OrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import {
  slotProvenStopped,
  type OrcadSlotOptions
} from '../../managed-server/activation/orcad-recovery-slot'
import { errorMessage } from '../../../shared/errors/error-message'
import { readRemoteOrcadBuildHash } from '../../managed-server/install/orcad-remote-build-hash'
import {
  requestOrcadTerminalCensus,
  type OrcadTerminalCensusRequestOptions
} from '../../managed-server/lifecycle/orcad-terminal-census-client'
import { updateTerminalCounts } from '../../managed-server/activation/orcad-fenced-stop'
import { tunneledOrcadPairingCode } from '../../managed-server/lifecycle/orcad-tunneled-pairing'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { listenWslOrcadStdioBridge } from './wsl-orcad-stdio-bridge'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  orcadLaunchBlockedCause,
  type OrcadLaunchBlockedError
} from '../../managed-server/activation/orcad-launch-blocked'

export type WslOrcadIncumbent = {
  census: OrcadTerminalCensus
  /** The incumbent's proven readiness; null when it could not be started or proven. */
  readiness: ServeReadiness | null
  /** Recount without wake and close terminal admission before activation stops the incumbent; unreadable never means zero. */
  recount: (admissionFenceId?: string) => Promise<OrcadTerminalCensus>
  /** Reopens the admission `recount` closed, when the incumbent keeps running. */
  releaseAdmission: (admissionFenceId?: string) => Promise<void>
  /** The slot guard refused to start the incumbent; an update deferred over it carries this. */
  launchBlocked?: OrcadLaunchBlockedError
}

type IncumbentArgs = {
  context: OrcadRemoteContext<WslOrcadHostTarget>
  slot: OrcadSlotOptions
  /** This desktop's enrolled pairing; null before its first pairing. */
  paired?: PairingOffer | null
  /** The staged candidate, whose runtime can read owner records if the incumbent's broke (#52171). */
  candidateVersion?: string
  assessChatRestart?: boolean
  keepRunningTurns?: boolean
}

const UNREADABLE: WslOrcadIncumbent = {
  census: UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
  readiness: null,
  recount: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
  releaseAdmission: async () => {}
}

/** An incumbent never woken has no daemon to ask; say which check stopped it, not that the daemon was silent. */
function unreadableBecause(
  because: string,
  launchBlocked?: OrcadLaunchBlockedError
): WslOrcadIncumbent {
  const census = {
    ...UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    unansweredBecause: because
  }
  return {
    ...UNREADABLE,
    census,
    recount: async () => census,
    ...(launchBlocked ? { launchBlocked } : {})
  }
}

function wakeBlockedReason(
  wake: Awaited<ReturnType<typeof wakeStoppedManagedOrcad>>,
  version: string
): string | null {
  if (wake.outcome === 'unverifiable') {
    return (
      `Orca could not tell whether orcad ${version} is still running on the host: its PID ` +
      'check was inconclusive, or another process still runs that build.'
    )
  }
  if (wake.outcome === 'fenced') {
    return 'Another launch or update holds the activation lock on the host.'
  }
  return wake.outcome === 'recovery-refused' ? wake.reason : null
}

export type WslOrcadIncumbentDependencies = {
  wake: typeof wakeStoppedManagedOrcad
  probe: typeof probeActiveOrcadReadiness
  readBuildHash: typeof readRemoteOrcadBuildHash
  listen: (
    transport: OrcadHostTransport,
    remotePort: number,
    target: WslOrcadHostTarget
  ) => Promise<StartedPortForward>
  census: typeof requestOrcadTerminalCensus
  provenStopped: typeof slotProvenStopped
}

const DEFAULT_DEPENDENCIES: WslOrcadIncumbentDependencies = {
  wake: wakeStoppedManagedOrcad,
  probe: probeActiveOrcadReadiness,
  readBuildHash: readRemoteOrcadBuildHash,
  listen: (transport, remotePort, target) =>
    listenWslOrcadStdioBridge(transport, {
      environmentId: target.id,
      distro: target.distro,
      remotePort,
      localPort: 0,
      label: `Orca server in WSL: ${target.label} (update check)`
    }),
  census: requestOrcadTerminalCensus,
  provenStopped: slotProvenStopped
}

/** Wake reboot/idle-stopped incumbent, census its daemon, then close the temporary bridge before returning. */
export async function readWslOrcadIncumbent(
  args: IncumbentArgs,
  dependencies: WslOrcadIncumbentDependencies = DEFAULT_DEPENDENCIES
): Promise<WslOrcadIncumbent> {
  const record = args.context.activationRecord
  const activatedAt = record.activatedAt ? Date.parse(record.activatedAt) : Number.NaN
  if (!record.active || !Number.isFinite(activatedAt) || activatedAt < 0) {
    return UNREADABLE
  }
  let readiness: ServeReadiness
  try {
    const wake = await dependencies.wake(args.slot)
    if (wake.outcome === 'started') {
      readiness = wake.readiness
    } else if (wake.outcome === 'serving') {
      const remoteInstallDir = managedOrcadInstallDir(args.context, record.active)
      readiness = await dependencies.probe(
        { ...args.slot, remoteInstallDir },
        {
          buildHash: await dependencies.readBuildHash(args.slot, remoteInstallDir),
          fullVersion: record.active
        }
      )
    } else {
      const because = wakeBlockedReason(wake, record.active)
      const launchBlocked = wake.outcome === 'recovery-refused' ? wake.launchBlocked : undefined
      return because ? unreadableBecause(because, launchBlocked) : UNREADABLE
    }
  } catch (error) {
    return await stoppedIncumbent(args, record.active, error, dependencies)
  }
  const counts = updateTerminalCounts((options) =>
    countIncumbentTerminals(args, readiness, activatedAt, dependencies, {
      ...options,
      assessChatRestart: args.assessChatRestart && options.closeAdmissionForMs !== 0,
      keepRunningTurns: args.keepRunningTurns
    })
  )
  return {
    census: await counts.countFirst(),
    readiness,
    recount: counts.recountCensus,
    releaseAdmission: counts.releaseIncumbentAdmission
  }
}

/** A failed wake may leave the incumbent proven dead (#52171); then only daemons, which the candidate probes, can hold terminals. */
async function stoppedIncumbent(
  args: IncumbentArgs,
  version: string,
  error: unknown,
  dependencies: WslOrcadIncumbentDependencies
): Promise<WslOrcadIncumbent> {
  const remoteDir = managedOrcadInstallDir(args.context, version)
  // A live data-root owner (e.g. orcad_instance_lock_held) means the incumbent survived its PID record.
  const fallback = args.candidateVersion
    ? [managedOrcadInstallDir(args.context, args.candidateVersion)]
    : []
  const provenStopped = (): Promise<boolean> =>
    dependencies.provenStopped(args.slot, remoteDir, fallback)
  // A guard refusal already says the server did not start, and why, in full. Kept even when the
  // slot can't be proven stopped (another uid's server on the data root), so the deferral holds.
  const launchBlocked = orcadLaunchBlockedCause(error)
  const unproven = launchBlocked
    ? unreadableBecause(launchBlocked.message, launchBlocked)
    : UNREADABLE
  try {
    if (!(await provenStopped())) {
      return unproven
    }
  } catch {
    return unproven
  }
  const census: OrcadTerminalCensus = {
    ...UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    inProcessSessions: 0,
    incumbentStopped: true,
    unansweredBecause: launchBlocked
      ? launchBlocked.message
      : `orcad ${version} is not running and could not be started: ${launchFailureSummary(error)}`
  }
  return {
    census,
    ...(launchBlocked ? { launchBlocked } : {}),
    readiness: null,
    // The activation recounts under its fence; another client may have started the slot since.
    recount: async () =>
      (await provenStopped().catch(() => false)) ? census : UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    releaseAdmission: async () => {}
  }
}

const LAUNCH_FAILURE_SUMMARY_MAX_CHARS = 240

/** The deferral reason reaches the UI; keep the first line, never the appended orcad.log tail. */
export function launchFailureSummary(error: unknown): string {
  const first = errorMessage(error).split(/\r?\n/u)[0]?.trim() ?? ''
  return first.length > LAUNCH_FAILURE_SUMMARY_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(first, LAUNCH_FAILURE_SUMMARY_MAX_CHARS - 1)}…`
    : first
}

async function countIncumbentTerminals(
  args: IncumbentArgs,
  readiness: ServeReadiness,
  activatedAt: number,
  dependencies: WslOrcadIncumbentDependencies,
  options: OrcadTerminalCensusRequestOptions
): Promise<OrcadTerminalCensus> {
  let forward: StartedPortForward | null = null
  try {
    forward = await dependencies.listen(
      args.slot.conn,
      orcadBoundPort(readiness) ?? ORCAD_MANAGED_REMOTE_PORT,
      args.context.target
    )
    // Use enrolled grants; startup offers would enroll a fresh device on every census.
    const offer = parsePairingCode(
      tunneledOrcadPairingCode(readiness, forward.entry.localPort, args.paired)
    )
    if (!offer) {
      return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
    }
    return await dependencies.census(
      pairedRuntimeConnectionFromOffer(offer),
      activatedAt,
      undefined,
      options
    )
  } catch {
    return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
  } finally {
    await forward?.close().catch(() => {})
  }
}
