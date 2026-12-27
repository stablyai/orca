import { createHash } from 'node:crypto'
import {
  latestNativeChatTransientNetworkCut,
  type TransientNetworkCut
} from '#shared/native-chat/transcript/continuation/native-chat-transient-network-cut'
import { latestRequestBoundary } from '../journal-sql-status-cuts'
import { readJournalSqlSweepCut } from './journal-sql-signed-out-continue'
import { readJournalSqlRequestFailure } from '../request-failures/journal-sql-request-failure-read'
import type { JournalSqlStatusContext } from '../status/journal-sql-status-context'

export type HostNetworkCut = TransientNetworkCut & {
  operationId: string
  fence?: number
  retryAt?: number
}

const WINDOW_MS = 6 * 60 * 60 * 1000
// A stable operation id prevents a restart or a late delivery receipt from repeating the same send.
const TAG = createHash('sha256').update('orca:network-continue').digest('hex').slice(0, 10)

export function readJournalSqlTransientNetworkCut(
  state: JournalSqlStatusContext,
  now: number
): HostNetworkCut | null {
  const latest = latestRequestBoundary(state, 0)
  if (
    latest.kind !== 'turn' ||
    latest.verdict !== 'failure' ||
    (state.stop && state.stop.sequence > latest.item.sequence)
  ) {
    return null
  }
  const failure = readJournalSqlRequestFailure(state.scope, {
    kind: 'request-failure',
    requestKind: 'turn',
    id: latest.item.itemId
  })
  if (failure.kind !== 'request-failure') {
    return null
  }
  const { items, submissions } = failure.snapshot
  const cut = latestNativeChatTransientNetworkCut(items, submissions, null, now)
  if (!cut || readJournalSqlSweepCut(state)) {
    return null
  }
  const { db, prefix } = state.scope
  const hash = createHash('sha256')
    .update(JSON.stringify([state.scope.sessionId, cut.turnItemId]))
    .digest('hex')
    .slice(0, 22)
  const operationId = `${String(cut.turnEndedAt).padStart(13, '0')}-${TAG}${hash}`
  if (state.submission(operationId)) {
    return null
  }
  // Count admissions, including unconfirmed deliveries, across provider and host restarts.
  const recent = db
    .prepare(`SELECT submitted_at FROM journal_submission_attempts INDEXED BY journal_submission_order
    WHERE session_id=? AND epoch=? AND current=1 AND submitted_at>? AND message_id GLOB ?
    ORDER BY submitted_at DESC LIMIT 1 OFFSET 2`)
    .get(...prefix, now - WINDOW_MS, `?????????????-${TAG}*`)
  return {
    ...cut,
    operationId,
    fence: state.itemFence(cut.turnItemId),
    retryAt: recent ? Number(recent.submitted_at) + WINDOW_MS : undefined
  }
}
