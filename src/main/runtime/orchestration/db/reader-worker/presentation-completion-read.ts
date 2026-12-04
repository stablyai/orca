import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import { dispatchCompletionEpoch } from '../dispatch-context/dispatch-completion-epoch'
import type { PresentationDispatchCandidate } from '../dispatch-context/presentation-completion-source'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { orchestrationReader } from './orchestration-reader-client'

export async function readFilePresentationCompletions(
  connection: OrchestrationDbConnection,
  now: number,
  signal: AbortSignal
): Promise<PresentationDispatchCandidate[]> {
  const reader = orchestrationReader()
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const { rows, localTimes } = await reader.read(
    connection,
    'presentationCompletions',
    { now, timeZone },
    signal
  )
  // An existing worker may still parse offsetless timestamps in the zone it started with.
  const times = localTimes.filter(({ stamp }) => {
    const epoch = dispatchCompletionEpoch(stamp)
    return epoch !== null && epoch >= now - AGENT_STATUS_STALE_AFTER_MS
  })
  return times.length === 0
    ? rows
    : rows.concat(await reader.read(connection, 'presentationLocalCompletions', { times }, signal))
}
