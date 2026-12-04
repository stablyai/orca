import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import { dispatchCompletionEpoch } from '../dispatch-context/dispatch-completion-epoch'
import type { CompletionBatch } from '../dispatch-context/presentation-completion-source'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { orchestrationReader } from './orchestration-reader-client'

export async function readFilePresentationCompletions(
  connection: OrchestrationDbConnection,
  now: number,
  signal: AbortSignal
): Promise<CompletionBatch> {
  const reader = orchestrationReader()
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const { rows, fingerprint, localTimes } = await reader.read(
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
  if (times.length === 0) {
    return { rows, fingerprint }
  }
  const local = await reader.read(connection, 'presentationLocalCompletions', { times }, signal)
  return {
    rows: rows.concat(local.rows),
    fingerprint: [fingerprint, local.fingerprint].filter(Boolean).join('.')
  }
}
