// Writes one journal step at the SQL layer, split out of journal-sql-steps for size.

import type Database from '../../sqlite/sync-database'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalStepOutcome, JournalWriterStep } from './writing/journal-writer-step'
import { resolveJournalTimelineItem } from './writing/journal-timeline-resolution'
import { resolveProviderTimelineSettlement } from '../agent-session-timeline/provider-timeline-writer-resolution'
import { journalLifecycleMutationItemId } from './writing/journal-lifecycle-mutation'
import { applyJournalDomainItem } from './journal-domain-item'
import { applyJournalDomainLifecycleOperation } from './journal-domain-taken-stop'
import { applyJournalDomainLifecycle } from './journal-domain-lifecycle'
import { journalDomainTimelineReads } from './journal-domain-timeline-reads'
import {
  claimJournalSettlementFence,
  hasJournalDomainSettlement,
  recordSettlement,
  type JournalDomainLifecycleCommit
} from './journal-domain-lifecycle'
import { journalDomainContextHead } from './journal-sql-continuation-context'
import {
  journalHistoryResolutionBytes,
  parseJournalHistoryMutations
} from './writing/journal-writer-step'

export function writeStep(
  db: Database.Database,
  command: JournalWriterCommand,
  step: JournalWriterStep,
  savedAt: number
): { commit?: JournalDomainLifecycleCommit; outcome: JournalStepOutcome } {
  let itemId: string | undefined
  const { target } = command
  if (step.kind === 'lifecycle') {
    if (Buffer.byteLength(JSON.stringify(step.input), 'utf8') + 512 > step.reservedBytes) {
      throw new Error('structured agent-session transition step exceeded its reserved size')
    }
    const commit = applyJournalDomainLifecycleOperation(
      db,
      target,
      { kind: 'lifecycle', input: step.input },
      savedAt,
      command.facts?.stopSettle
    )
    return { commit, outcome: { kind: 'committed', wrote: commit.coordinates.length > 0 } }
  }
  const view = journalDomainTimelineReads(
    db,
    target,
    command.facts?.stopSettle,
    step.kind === 'settlement' ? undefined : step.options.fence
  )
  if (step.kind === 'settlement') {
    if (hasJournalDomainSettlement(db, target, step.settlementId)) {
      return { outcome: { kind: 'committed', wrote: false } }
    }
    const resolution = step.resolution
    let mutations
    if (resolution.kind === 'history-catch-up') {
      const cursor = journalDomainContextHead(db, target)
      if (
        Atomics.load(resolution.permit, 0) !== 1 ||
        Date.now() >= resolution.deadline ||
        target.epoch !== resolution.expectedCursor.epoch ||
        cursor.sequence !== resolution.expectedCursor.sequence
      ) {
        return { outcome: { kind: 'dropped' } }
      }
      const bytes = journalHistoryResolutionBytes(step.settlementId, resolution) + 512
      if (bytes > step.reservedBytes) {
        throw new Error('structured agent-session transition step exceeded its reserved size')
      }
      const verified = new Set<string>()
      for (const expected of resolution.expectedItems) {
        const current = view.item(expected.key)
        const canonical = canonicalItemId(db, target, expected.key)
        if (
          verified.has(expected.key) ||
          canonical !== expected.canonicalItemId ||
          current?.revision !== expected.revision
        ) {
          return { outcome: { kind: 'dropped' } }
        }
        verified.add(expected.key)
      }
      const historyMutations = parseJournalHistoryMutations(resolution.serializedMutations)
      const seen = new Set<string>()
      for (const mutation of historyMutations) {
        const key = agentJournalItemKey(mutation.identity)
        const canonical = canonicalItemId(db, target, key)
        if (seen.has(canonical) || (!verified.has(key) && view.item(canonical))) {
          return { outcome: { kind: 'dropped' } }
        }
        seen.add(canonical)
      }
      if (resolution.toolTurns) {
        claimJournalSettlementFence(db, target, step.fence)
        for (const [key, turn] of resolution.toolTurns) {
          if (!view.settlementValue?.(key)) {
            recordSettlement(db, target, `${key}:${turn}`)
          }
        }
      }
      mutations = historyMutations
    } else {
      mutations = resolveProviderTimelineSettlement(view, resolution)
      const seen = new Set<string>()
      for (const mutation of mutations) {
        const canonical = canonicalItemId(db, target, journalLifecycleMutationItemId(mutation))
        if (seen.has(canonical)) {
          throw new Error('journal_resolved_lifecycle_batch_names_item_twice')
        }
        seen.add(canonical)
      }
    }
    const commit = applyJournalDomainLifecycle(
      db,
      target,
      {
        settlementId: step.settlementId,
        fence: step.fence,
        ownerFence: step.ownerFence,
        recovered: step.recovered,
        mutations
      },
      savedAt,
      command.facts?.stopSettle
    )
    return {
      commit,
      outcome: { kind: 'committed', wrote: commit.coordinates.length > 0, itemId }
    }
  }
  let identity
  let body
  let options = step.options
  let details
  if (step.kind === 'creation-fact') {
    const key = agentJournalItemKey(step.identity)
    if (
      step.epoch !== target.epoch ||
      view.item(key) ||
      db
        .prepare(
          `SELECT 1 FROM journal_item_tombstones WHERE session_id=? AND epoch=? AND item_id=?`
        )
        .get(target.sessionId, target.epoch, key)
    ) {
      return { outcome: { kind: 'dropped' } }
    }
    identity = step.identity
    body = step.body
  } else if (step.kind === 'resolved-item') {
    const resolved = resolveJournalTimelineItem(
      view,
      step.resolution,
      step.options.turnScope,
      step.reservedBytes
    )
    if (resolved.kind === 'dropped') {
      if ('settlementId' in resolved && resolved.settlementId) {
        const { settlementId, ...outcome } = resolved
        claimJournalSettlementFence(db, target, step.options.fence)
        recordSettlement(db, target, settlementId)
        return { outcome }
      }
      return { outcome: resolved }
    }
    const { kind: _kind, item, ...facts } = resolved
    identity = item.identity
    body = item.body
    itemId = agentJournalItemKey(identity)
    options = { ...options, turnScope: item.turnScope ?? options.turnScope }
    details = facts
  } else {
    identity = step.identity
    body = step.body
  }
  if (Buffer.byteLength(JSON.stringify({ identity, body }), 'utf8') + 512 > step.reservedBytes) {
    throw new Error('structured agent-session transition step exceeded its reserved size')
  }
  const written = applyJournalDomainItem(
    db,
    target,
    { kind: 'item', identity, body, options },
    savedAt,
    command.facts?.stopSettle
  )
  const snapshot = step.kind === 'resolved-item' && step.resolution.kind === 'text-snapshot'
  const commit: JournalDomainLifecycleCommit = {
    ...written,
    ...(snapshot ? { invalidatedItemIds: [] } : {}),
    removedItemIds: [],
    coordinates:
      written.outcome.kind === 'committed' && written.outcome.wrote
        ? [{ kind: 'item', epoch: target.epoch, seq: written.cursor.sequence }]
        : []
  }
  // The producer may answer a pending request by the saved row's id: hand back the canonical
  // key of what actually landed (aliases resolve to the row's original writer).
  const canonical =
    itemId && step.kind === 'resolved-item' ? canonicalItemId(db, target, itemId) : itemId
  return {
    commit,
    outcome: {
      ...written.outcome,
      ...details,
      ...(canonical ? { itemId: canonical } : {})
    }
  }
}

export function canonicalItemId(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  key: string
): string {
  const alias = db
    .prepare(
      `SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?`
    )
    .get(target.sessionId, target.epoch, key)
  return alias ? String(alias.item_id) : key
}
