import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  assessOrcadLiveDaemonCrossing,
  describeDaemonProtocols,
  type OrcadDaemonProtocolFacts
} from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import { listLiveDaemonGenerations } from '../../daemon/launch/daemon-generation-liveness'
import { collectOrcadTerminalCensus } from '../diagnostics/orcad-terminal-census'
import { leaseOrcadTerminalAdmissionClosed } from '../host-lifecycle/managed-stop/orcad-stop-terminal-admission'

/** The managed census waits this long for a spawn admitted before its close. */
const SPAWN_SETTLE_MS = 10_000

/** Refuse an update that would end a terminal: one running in-process, or one whose daemon the candidate cannot attach. */
export async function assertOrcadTerminalRestartSafe(options: {
  targetVersion: string
  candidateDaemonProtocol: OrcadDaemonProtocolFacts | null
  hostDaemonProtocols?: readonly number[] | null
  collectTerminalCensus?: () => Promise<OrcadTerminalCensus>
}): Promise<void> {
  const collectCensus = options.collectTerminalCensus ?? (() => collectOrcadTerminalCensus(0))
  const census = await collectCensus()
  const inProcess = census.inProcessSessions ?? 0
  if (inProcess > 0) {
    throw new Error(
      `${inProcess} terminal${inProcess === 1 ? ' runs' : 's run'} inside the orcad process ` +
        'itself because its terminal daemon is degraded or not running. Any restart ends ' +
        `${inProcess === 1 ? 'it' : 'them'}. Close ${inProcess === 1 ? 'it' : 'them'}, then update.`
    )
  }
  const noDaemonStarted =
    census.liveSessions === null &&
    census.inProcessSessions === 0 &&
    Array.isArray(options.hostDaemonProtocols) &&
    options.hostDaemonProtocols.length === 0
  if (noDaemonStarted || census.liveSessions === 0) {
    return
  }
  const unverifiable = `Cannot verify whether active terminal sessions would survive updating to ${options.targetVersion}. Retry once the terminal daemon is healthy or after closing active terminals.`
  if (!options.candidateDaemonProtocol) {
    throw new Error(unverifiable)
  }
  const crossing = assessOrcadLiveDaemonCrossing(
    census,
    options.candidateDaemonProtocol,
    options.hostDaemonProtocols ?? undefined
  )
  if (crossing.state === 'strands-live-terminals') {
    throw new Error(
      `Update ${options.targetVersion} cannot attach live terminal daemon (${describeDaemonProtocols(crossing.unattachable)}). Close active terminals and retry.`
    )
  }
  if (crossing.state === 'unverifiable') {
    throw new Error(unverifiable)
  }
}

/**
 * An install's last look before it stops the server: closes terminal admission first, waits for
 * spawns admitted earlier, then counts against the daemon generations alive now. Returns the
 * close for the caller to keep until exit; a refusal reopens admission.
 */
export async function closeOrcadTerminalAdmissionForRestart(options: {
  targetVersion: string
  candidateDaemonProtocol: OrcadDaemonProtocolFacts | null
  userDataPath: string
  collectTerminalCensus?: () => Promise<OrcadTerminalCensus>
  listDaemonGenerations?: typeof listLiveDaemonGenerations
  leaseTerminalAdmission?: typeof leaseOrcadTerminalAdmissionClosed
}): Promise<{ release: () => void }> {
  // Closed before the count: a terminal admitted after it would die with the stop, uncounted.
  const admission = (options.leaseTerminalAdmission ?? leaseOrcadTerminalAdmissionClosed)()
  if (!admission) {
    throw new Error('This server is still starting. Try again in a moment.')
  }
  try {
    if (!(await admission.spawnsSettled(SPAWN_SETTLE_MS))) {
      throw new Error('A terminal is still starting on this server. Try again in a moment.')
    }
    // Staging's answer is old by now: a daemon generation may have been replaced since.
    const generations = await (options.listDaemonGenerations ?? listLiveDaemonGenerations)(
      daemonRuntimeDirFor(options.userDataPath)
    )
    if (!generations) {
      throw new Error(
        `Cannot verify whether active terminal sessions would survive updating to ${options.targetVersion}. Retry once the terminal daemon is healthy or after closing active terminals.`
      )
    }
    await assertOrcadTerminalRestartSafe({
      targetVersion: options.targetVersion,
      candidateDaemonProtocol: options.candidateDaemonProtocol,
      hostDaemonProtocols: generations.map((generation) => generation.protocolVersion),
      collectTerminalCensus: options.collectTerminalCensus
    })
    return admission
  } catch (error) {
    admission.release()
    throw error
  }
}
