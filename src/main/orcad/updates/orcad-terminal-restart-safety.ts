import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  assessOrcadLiveDaemonCrossing,
  describeDaemonProtocols,
  type OrcadDaemonProtocolFacts
} from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import { collectOrcadTerminalCensus } from '../diagnostics/orcad-terminal-census'

/** Refuse an update that would end a terminal: one running in-process, or one whose daemon the candidate cannot attach. */
export async function assertOrcadTerminalRestartSafe(options: {
  targetVersion: string
  candidateDaemonProtocol: OrcadDaemonProtocolFacts | null
  hostDaemonProtocols?: readonly number[] | null
  collectTerminalCensus?: (signal?: AbortSignal) => Promise<OrcadTerminalCensus>
  /** A wedged daemon answers after its own timeout, which is longer than a host stop may take. */
  signal?: AbortSignal
}): Promise<void> {
  const collectCensus =
    options.collectTerminalCensus ?? ((signal) => collectOrcadTerminalCensus(0, signal))
  const census = await untilAborted(() => collectCensus(options.signal), options.signal)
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

/** Starts nothing once the host is stopping, and stops waiting when it stops; the wait itself may have no way to be cancelled. */
export async function untilAborted<T>(
  start: () => Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> {
  if (!signal) {
    return start()
  }
  signal.throwIfAborted()
  const aborted = Promise.withResolvers<never>()
  // The loser of the race must not surface as an unhandled rejection.
  aborted.promise.catch(() => {})
  const onAbort = (): void => aborted.reject(signal.reason)
  // Listening before the work starts: the work itself may be what stops the host.
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const work = start()
    work.catch(() => {})
    return await Promise.race([work, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
