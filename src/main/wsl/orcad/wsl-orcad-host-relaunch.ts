/**
 * #43632: before WSL hosts, users reached a distro through an SSH host, which starts orcad without
 * the WSL host marker. A same-version connect reuses that server, which then refuses project
 * moves. Restart it as a WSL host only when a fenced recount proves no terminal and no native chat
 * runs on it; an SSH client still attached reconnects to the new server. Otherwise nothing stops,
 * and the host row offers "Restart as WSL host". A server a WSL host started without this distro's
 * registry id refuses the same moves, and is restarted under the same rules.
 */
import { orcadRecoveryRefusalError } from '../../managed-server/activation/orcad-launch-blocked'
import {
  ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE,
  ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE,
  type WslHostDeferredUpdate
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { readOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record-store'
import type { OrcadSlotOptions } from '../../managed-server/activation/orcad-recovery-slot'
import type { OrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import { stopIdleOrcadForRestart } from '../../managed-server/lifecycle/orcad-idle-restart-stop'
import { wakeStoppedManagedOrcad } from '../../managed-server/lifecycle/orcad-managed-wake'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { readWslOrcadIncumbent } from './wsl-orcad-incumbent'
import type { WslOrcadLaunchFacts } from './wsl-orcad-active-probe'
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  describeOrcadLiveWork,
  type OrcadTerminalCensus
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'

/** What the connect serves after checking how its server was started. */
export type WslOrcadHostRelaunch =
  | {
      ready: true
      /** Set when the server restarted and was probed again. */
      readiness: ServeReadiness | null
      /** Set when it still cannot take a move: the host row offers Restart as WSL host. */
      deferredUpdate: WslHostDeferredUpdate | null
    }
  /** A stop may have been sent or is held: the connect must not report this server ready. */
  | { ready: false; deferredUpdate: WslHostDeferredUpdate }

// Environments this run already restarted once: if the server comes back without the marker (an
// SSH client woke it first), later connects only offer the restart instead of bouncing it again.
const restartedThisSession = new Set<string>()

type WslHostRelaunchCause = 'not-wsl-host' | 'distro-id'

const CAUSES: Record<WslHostRelaunchCause, { code: string; started: string; lost: string }> = {
  'not-wsl-host': {
    code: ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE,
    started: 'was not started as a WSL host (an SSH host usually started it)',
    lost:
      'This host’s Orca server was restarted as a WSL host, but it came back without the WSL host ' +
      'marker, likely because an SSH host started it again. Disconnect that SSH host, then restart it now.'
  },
  'distro-id': {
    code: ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE,
    started: 'was started without this distro’s Windows registration id',
    lost:
      'This host’s Orca server was restarted, but it came back without this distro’s Windows ' +
      'registration id. Restart it now.'
  }
}

type WslHostRelaunchArgs = {
  environmentId: string
  context: OrcadRemoteContext<WslOrcadHostTarget>
  slot: OrcadSlotOptions
  fullVersion: string
  paired: PairingOffer | null
  /** A project move to this distro runs here: a restart would cut it off, as an update would. */
  moveRunning: () => boolean
  readIncumbent?: typeof readWslOrcadIncumbent
  /** Reads the restarted server again: its readiness, and how it was started. */
  reprobe: () => Promise<{ readiness: ServeReadiness; launch: WslOrcadLaunchFacts }>
}

type WslHostLaunchCheck = {
  launch: WslOrcadLaunchFacts
  /** This connect's own read of the distro's id; null when it failed. */
  connectDistroId: string | null
  rereadDistroId: () => Promise<string | null>
}

/** Null when the serving orcad was started so that it can take a move. */
export async function relaunchUnlessMoveReady(
  args: WslHostRelaunchArgs & WslHostLaunchCheck
): Promise<WslOrcadHostRelaunch | null> {
  const cause = await relaunchCause(args)
  return cause ? relaunchAsWslHost(args, cause) : null
}

async function relaunchCause({
  launch,
  connectDistroId,
  rereadDistroId
}: WslHostLaunchCheck): Promise<WslHostRelaunchCause | null> {
  if (launch.mode !== 'wsl-host') {
    return launch.mode === 'other' ? 'not-wsl-host' : null
  }
  if (launch.distroGuid && (!connectDistroId || launch.distroGuid === connectDistroId)) {
    return null
  }
  // Read again: this connect's answer may have failed, or predate a re-registered distro.
  const distroId = await rereadDistroId()
  // Still unreadable: a restart would start it without the id again, so it serves as it is.
  return distroId && distroId !== launch.distroGuid ? 'distro-id' : null
}

async function relaunchAsWslHost(
  args: WslHostRelaunchArgs,
  causeKind: WslHostRelaunchCause
): Promise<WslOrcadHostRelaunch> {
  const cause = CAUSES[causeKind]
  // Its own action, Restart as WSL host, ends the terminals; Force update would not help.
  const deferral = (reason: string): WslHostDeferredUpdate => ({
    candidateVersion: args.fullVersion,
    code: cause.code,
    reason,
    forceable: false
  })
  const deferred = (reason: string): Extract<WslOrcadHostRelaunch, { ready: true }> => ({
    ready: true,
    readiness: null,
    deferredUpdate: deferral(reason)
  })
  if (restartedThisSession.has(args.environmentId)) {
    return deferred(cause.lost)
  }
  if (args.moveRunning()) {
    return deferred(
      'A project is moving to this host; its server restarts as a WSL host once the move finishes.'
    )
  }
  // The connect read its record before its own install or update activated this server.
  const activationRecord = await readOrcadActivationRecord(args.slot).catch(() => null)
  if (!activationRecord) {
    return deferred(terminalsRunning(cause.started, null))
  }
  const incumbent = await (args.readIncumbent ?? readWslOrcadIncumbent)({
    context: { ...args.context, activationRecord },
    slot: args.slot,
    paired: args.paired
  })
  const { census } = incumbent
  // An unanswered count is unknown, never zero; in-process terminals end with orcad itself.
  if (census.liveSessions !== 0 || (census.inProcessSessions ?? 0) !== 0) {
    return deferred(terminalsRunning(cause.started, census.liveSessions, census.liveRelays))
  }
  const chats = chatsRunning(cause.started, census)
  if (chats !== null) {
    return deferred(chats)
  }
  const stopped = await stopIdleOrcadForRestart(args.slot, {
    recountCensus: incumbent.recount,
    releaseIncumbentAdmission: incumbent.releaseAdmission,
    refuseOtherWork: (recounted) => chatsRunning(cause.started, recounted)
  })
  if (stopped.state === 'terminals-running') {
    return deferred(terminalsRunning(cause.started, stopped.liveSessions, stopped.liveRelays))
  }
  if (stopped.state === 'kept') {
    // A stop that may be underway is never reported ready. Any other kept stop (a lock another
    // client holds, a stale count, a withdrawn or refused stop) left the server serving.
    return stopped.mayBeStopping
      ? {
          ready: false,
          deferredUpdate: deferral(stopped.reason)
        }
      : deferred(stopped.reason)
  }
  restartedThisSession.add(args.environmentId)
  // The WSL transport starts it detached, with the marker.
  const wake = await wakeStoppedManagedOrcad(args.slot)
  // Fenced: another client (an SSH host) is starting it now; the probe that follows decides.
  if (wake.outcome !== 'started' && wake.outcome !== 'serving' && wake.outcome !== 'fenced') {
    // A guard refusal keeps its verdict, so a lasting one ends the retry ladder.
    throw wake.outcome === 'recovery-refused'
      ? orcadRecoveryRefusalError(wake)
      : new Error(
          `This host’s Orca server stopped to restart as a WSL host but did not start again (${wake.outcome}); connect to start it.`
        )
  }
  const { readiness, launch } = await args.reprobe()
  // Another client woke it first: offer the restart rather than bouncing it again.
  return launch.mode === 'other' ||
    (causeKind === 'distro-id' && launch.mode === 'wsl-host' && !launch.distroGuid)
    ? { ...deferred(cause.lost), readiness }
    : {
        ready: true,
        readiness,
        deferredUpdate: null
      }
}

function terminalsRunning(
  started: string,
  liveSessions: number | null,
  liveRelays?: number | null
): string {
  const what =
    liveSessions === null
      ? 'Orca could not count its terminals'
      : liveRelays
        ? `it still has ${describeOrcadLiveWork(liveSessions, liveRelays)}`
        : `${liveSessions} terminal${liveSessions === 1 ? ' runs' : 's run'} on it`
  return (
    `This host’s Orca server ${started}, and ${what}. ` +
    'It restarts as a WSL host when Orca next connects with no terminals or chats running, or restart it now.'
  )
}

/** A chat's provider runs inside orcad, so the stop would end its turn; an unreported count is unknown. */
function chatsRunning(started: string, census: OrcadTerminalCensus): string | null {
  const chats = census.chatSessions
  if (chats === 0) {
    return null
  }
  const what =
    typeof chats !== 'number'
      ? 'Orca could not tell whether a chat runs on it'
      : `${chats} chat${chats === 1 ? ' runs' : 's run'} on it`
  return (
    `This host’s Orca server ${started}, and ${what}. ` +
    'It restarts as a WSL host when Orca next connects with no terminals or chats running, or restart it now.'
  )
}
