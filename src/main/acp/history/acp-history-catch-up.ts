import { createHash } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalLifecycleIdentityMutationInput } from '../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import {
  HISTORICAL_FOLLOWUP_TURN_PREFIX,
  isHistoricalProviderTimelineItem
} from '../../native-chat/agent-session-timeline/provider-timeline-history'
import {
  createLegacyProviderTimelineIdentityScheme,
  providerTimelineKeyPart
} from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { providerKey } from '../../native-chat/agent-session-timeline/provider-timeline-rows'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  continuedOutsideRecordId,
  runHistoryCatchUp,
  type HistoryCatchUpBatchEntry
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import {
  HISTORY_CATCH_UP_MAX_IMPORT_BYTES,
  createHistoryCatchUpBatches
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpHistoryItem } from './acp-history-journal-overlay'
import {
  acpHistoryTurns,
  type AcpIdentifiedHistoryTurn,
  type AcpLoadHistoryFrame
} from './acp-history-replay'
import { translateHistoryTurn, type AcpHistoryScope } from './acp-history-translation'
import { acpHistoryHasOutput } from './acp-history-turn-content'
import {
  acpAdoptedRecordIds,
  matchAcpHistoryTurns,
  type AcpHistoryCandidate,
  type AcpHistoryReadJournal
} from './acp-history-turn-matching'
import {
  acpHistoryDividerKey,
  readAcpHistoryBodies,
  readAcpHistoryJournal
} from './acp-history-journal-view'
import { acpAgentName } from '../session/acp-structured-agent-definitions'

// Only provider-keyed, turn-independent outputs agree in identity between live runs and replay.
const FOLLOWUP_RECORD_PREFIXES = [
  'message:',
  'tool:',
  'diff:',
  'background-task:',
  'subagent-result:'
].map((prefix) => providerTimelineKeyPart(prefix))

function nativeFollowupItems(
  scope: AcpHistoryScope,
  candidate: AcpHistoryCandidate,
  journal: AcpHistoryReadJournal,
  check: () => void
): AcpHistoryItem[] {
  if (
    scope.identity !== 'user-message-id' ||
    acpAdoptedRecordIds(candidate.source.messageIds).some((id) => journal.adopted.has(id))
  ) {
    return []
  }
  const ns = providerTimelineKeyPart(scope.providerSessionId)
  const itemPrefix = `item:p:${ns}:${ns}/`
  const missing: AcpHistoryItem[] = []
  for (const item of candidate.items) {
    check()
    if (
      !acpHistoryHasOutput(item.body) ||
      item.identity.provider !== 'legacy' ||
      !item.identity.recordId.startsWith(itemPrefix)
    ) {
      continue
    }
    const key = item.identity.recordId.slice(itemPrefix.length)
    if (
      FOLLOWUP_RECORD_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
      journal.placement(agentJournalItemKey(item.identity)) === null
    ) {
      missing.push(item)
    }
  }
  const first = missing[0]
  if (!first) {
    return []
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([candidate.source.turn, agentJournalItemKey(first.identity)]))
    .digest('hex')
    .slice(0, 24)
  const scheme = createLegacyProviderTimelineIdentityScheme({
    agent: scope.agent,
    sessionId: scope.sessionId
  })
  const address = {
    namespace: scope.providerSessionId,
    key: providerKey(`${HISTORICAL_FOLLOWUP_TURN_PREFIX}${digest}`)
  }
  const turnIdentity = scheme.turn(address)
  const turnItemId = agentJournalItemKey(turnIdentity)
  const turnMutation: AcpHistoryItem = {
    kind: 'item',
    identity: turnIdentity,
    body: agentJournalTurnBody({
      turnId: scheme.turnId(address),
      state: 'completed',
      userItemId: turnItemId
    }),
    turnScope: { kind: 'thread' as const }
  }
  return [
    turnMutation,
    ...missing.map((item) => ({ ...item, turnScope: { kind: 'turn' as const, turnItemId } }))
  ]
}

export type AcpHistoryCatchUpInput = AcpHistoryScope & {
  frames: readonly AcpLoadHistoryFrame[]
  sink: StructuredAgentSessionEventSink
  assertCurrent: () => void
  signal?: AbortSignal
  timeoutMs?: number
  logger?: StructuredAgentSessionLogger
}

/** Optional history work owns no sends; one checked runner settlement lands all changed bodies. */
export async function catchUpAcpHistory(input: AcpHistoryCatchUpInput): Promise<void> {
  let candidates: AcpHistoryCandidate[] = []
  await runHistoryCatchUp({
    agentName: acpAgentName(input.agent),
    scope: 'acp-history-catch-up',
    sessionId: input.sessionId,
    sink: input.sink,
    assertCurrent: input.assertCurrent,
    signal: input.signal,
    timeoutMs: input.timeoutMs ?? 30_000,
    ...(input.logger ? { logger: input.logger } : {}),
    readView: (history) => readAcpHistoryJournal(input, history, candidates),
    prepare: async ({ view, history, check, yieldTurn }) => {
      // Derive source keys once without saved facts, then capture before any saved read or yield.
      candidates = acpHistoryTurns(input.frames, input.identity, check)
        .filter((turn): turn is AcpIdentifiedHistoryTurn => turn.turn !== null)
        .map((source) => ({
          source,
          items: translateHistoryTurn(input, source, check)
        }))
      const baseline = await view()
      const { kind } = matchAcpHistoryTurns(
        input,
        baseline.journal,
        candidates,
        baseline.importedAt,
        baseline.requests,
        check,
        baseline.covered
      )
      const planned = candidates.map((candidate) => {
        check()
        const coverage = kind.get(candidate.source.turn)
        if (coverage === 'adopted') {
          return { source: candidate.source, items: [] }
        }
        if (coverage === 'native') {
          return {
            source: candidate.source,
            items: nativeFollowupItems(input, candidate, baseline.journal, check)
          }
        }
        return candidate
      })
      // Only rows a plan may write need saved bodies: dividers, uncovered turns, and missing follow-ups.
      const { read, canonical } = await readAcpHistoryBodies(
        history,
        baseline,
        planned.flatMap(({ source, items }) => [
          acpHistoryDividerKey(input, source.turn),
          ...items.map((item) => agentJournalItemKey(item.identity))
        ])
      )
      const desired = new Map<
        string,
        {
          mutation: JournalLifecycleIdentityMutationInput
          saved: AgentJournalRenderItem | null
          bytes: number
        }
      >()
      let retainedBytes = 0
      const compose = (mutation: JournalLifecycleIdentityMutationInput) => {
        check()
        const key = agentJournalItemKey(mutation.identity)
        if ((canonical.get(key) ?? key) !== key) {
          throw new Error('unowned-history-target')
        }
        const previous = desired.get(key)
        // Occurrences are complete snapshots; only the body replaces first creation metadata.
        const final =
          previous?.mutation.kind === 'item' && mutation.kind === 'item'
            ? { ...previous.mutation, body: mutation.body }
            : mutation
        const bytes = Buffer.byteLength(JSON.stringify(final), 'utf8')
        retainedBytes += bytes - (previous?.bytes ?? 0)
        if (retainedBytes > HISTORY_CATCH_UP_MAX_IMPORT_BYTES) {
          throw new Error('too-large')
        }
        desired.set(key, { mutation: final, saved: previous?.saved ?? read(key), bytes })
      }
      for (const { source, items } of planned) {
        check()
        const dividerIdentity = {
          provider: 'legacy',
          agent: input.agent,
          sessionId: input.sessionId,
          recordId: continuedOutsideRecordId(source.turn)
        } as const
        const dividerKey = acpHistoryDividerKey(input, source.turn)
        const savedDivider = read(dividerKey)
        if (savedDivider) {
          compose({ kind: 'tombstone', identity: dividerIdentity })
        }
        if (items.length === 0) {
          continue
        }
        for (const mutation of items) {
          check()
          const key = agentJournalItemKey(mutation.identity)
          const held = read(key)
          if (held && !isHistoricalProviderTimelineItem(held, read)) {
            throw new Error('unowned-history-target')
          }
          compose(
            held
              ? { ...mutation, turnScope: held.turnScope ?? mutation.turnScope, linkage: undefined }
              : mutation
          )
        }
        await yieldTurn()
      }
      const writes: { key: string; entry: HistoryCatchUpBatchEntry }[] = []
      let checked = 0
      for (const [key, { mutation, saved }] of desired) {
        check()
        if (mutation.kind === 'tombstone') {
          if (saved) {
            writes.push({
              key,
              entry: { mutation, expected: { canonicalItemId: key, revision: saved.revision } }
            })
          }
        } else if (!saved) {
          writes.push({ key, entry: { mutation } })
        } else if (JSON.stringify(saved.body) !== JSON.stringify(mutation.body)) {
          writes.push({
            key,
            entry: { mutation, expected: { canonicalItemId: key, revision: saved.revision } }
          })
        }
        if (++checked % 256 === 0) {
          await yieldTurn()
        }
      }
      const batches = createHistoryCatchUpBatches(() => {})
      for (let index = 0; index < writes.length; index++) {
        check()
        const current = writes[index]!
        const next = writes[index + 1]
        const turn =
          current.entry.mutation.kind === 'item'
            ? readAgentJournalTurn(current.entry.mutation.body)
            : null
        const pairNext =
          turn !== null &&
          next !== undefined &&
          next.entry.mutation.kind === 'item' &&
          (turn.userItemId === current.key
            ? next.entry.mutation.turnScope.kind === 'turn' &&
              next.entry.mutation.turnScope.turnItemId === current.key
            : turn.userItemId === next.key)
        if (pairNext) {
          batches.pushGroup([current.entry, next.entry])
          index++
        } else if (current.entry.expected) {
          batches.revise(current.entry.mutation, current.entry.expected)
        } else {
          batches.push(current.entry.mutation)
        }
        await batches.pause()
      }
      check()
      return batches.size
        ? await batches.finish('acp-history-import', [
            baseline.physicalCursor.epoch,
            input.providerSessionId
          ])
        : null
    }
  })
}
