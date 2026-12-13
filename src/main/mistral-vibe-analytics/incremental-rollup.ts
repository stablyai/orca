import type { VibeRates } from './model-pricing'
import type SyncDatabase from '../sqlite/sync-database'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { vibeUsageHash } from './live-usage-index'
import type { VibeSessionReading } from './session-reader'
import { aggregation, mergeVibeRollups } from './session-rollup'
import type { VibeLedgerEvent, VibeSessionRollup } from './types'

/** A contiguous, fully observed history can extend its report from its last immutable row. */
export function incrementalVibeRollup(
  db: SyncDatabase,
  id: string,
  source: string,
  reading: VibeSessionReading | undefined,
  cached: VibeSessionRollup | undefined,
  resolve: UsageWorktreeResolver,
  pricing: ReadonlyMap<string, VibeRates | null>
) {
  if (db.prepare('SELECT 1 FROM legacy WHERE session_id=? LIMIT 1').get(id)) {
    return null
  }
  const cursor = cached?.cursor
  const previous =
    cursor?.source === source &&
    cached?.mtimeMs !== -1 &&
    db.prepare('SELECT token FROM events WHERE rowid=? AND session_id=?').get(cursor.rowid, id)
      ?.token === cursor.token
      ? cached
      : undefined
  const previousSession = previous?.sessions[0]
  const after = previous?.cursor?.rowid ?? 0
  let token = previous?.cursor?.token
  let rowid = after
  let hash = previous?.cursor?.hash
  let timestamp = previousSession?.lastTimestamp ?? ''
  let input = previousSession?.totalInputTokens ?? 0
  let output = previousSession?.totalOutputTokens ?? 0
  let cachedInput = previousSession?.totalCachedInputTokens ?? 0
  const turns = new Set<string>()
  const live = aggregation.createAccumulator()
  const priorTurn = db.prepare(
    'SELECT 1 FROM events WHERE session_id=? AND turn_id=? AND rowid<=? LIMIT 1'
  )
  for (const row of db
    .prepare('SELECT rowid,body,token FROM events WHERE session_id=? AND rowid>? ORDER BY rowid')
    .iterate(id, after)) {
    const event: VibeLedgerEvent = JSON.parse(String(row.body))
    const pre = event.previousCounts
    if (
      event.previousEventHash !== hash ||
      event.timestamp < timestamp ||
      pre.inputTokens !== input ||
      pre.outputTokens !== output ||
      pre.cachedInputTokens !== cachedInput
    ) {
      return null
    }
    event.rates = event.model ? pricing.get(event.model) : null
    const attributed = attributeUsageEvent(event, resolve)
    if (!attributed) {
      return null
    }
    const counted = turns.has(event.turnId) || (after > 0 && priorTurn.get(id, event.turnId, after))
    live.add(attributed, counted ? 0 : 1)
    turns.add(event.turnId)
    input += event.inputTokens
    output += event.outputTokens
    cachedInput += event.cachedInputTokens
    timestamp = event.timestamp
    hash = vibeUsageHash(event.eventKey)
    rowid = Number(row.rowid)
    token = String(row.token)
  }
  if (
    !hash ||
    !token ||
    (reading &&
      (reading.event.inputTokens > input ||
        reading.event.outputTokens > output ||
        reading.event.cachedInputTokens > cachedInput))
  ) {
    return null
  }
  const result = live.finalize()
  return {
    ...mergeVibeRollups(previous ? [previous, result] : [result]),
    cursor: { source, rowid, hash, token }
  }
}
