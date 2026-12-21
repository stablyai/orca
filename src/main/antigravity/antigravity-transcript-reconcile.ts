// Reconciles an at-rest Antigravity chat journal against agy's transcript on disk when the
// conversation was rewound or continued externally (e.g. via `agy -r`), preserving untouched turns.

import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import {
  hasAntigravityAdvance,
  recheckAntigravityAdvance
} from './antigravity-transcript-advance-proof'
import { buildAtRestHistoryIdentityKey } from '../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { activeProviderContext } from '../../shared/agent-session/conversation-context/agent-session-provider-context'
import { createAtRestHistorySink } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { runHistoryCatchUp } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionGoneRun } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionExternalHistoryAdvanceInput as Advance } from '../native-chat/agent-session-wire/host/structured-agent-session-idle-child-history-refresh'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { readAntigravityJournalView } from './antigravity-transcript-journal-view'
import {
  getReconcileCacheEntry,
  reconcileCursorKey,
  storeReconcileCooldown,
  storeReconcileSuccess
} from './antigravity-transcript-reconcile-cache'
import { planAntigravityReconcileBatches } from './antigravity-transcript-reconcile-plan'
import {
  type AntigravityTranscriptSource,
  findAntigravityTranscriptSource,
  revalidateAntigravitySourceStamp
} from './antigravity-transcript-source-discovery'
import { planNormalizedAntigravityUserSteps } from './antigravity-transcript-prompt-digests'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

// The host's at-rest scheduler holds the read permit and keeps one flight per chat.
const TOTAL_DEADLINE_MS = 10_000

async function isSourceStillCurrent(source: AntigravityTranscriptSource, signal: AbortSignal) {
  return (await revalidateAntigravitySourceStamp(source, signal)) === source.stamp
}

function admittedSession(input: StructuredAgentSessionGoneRun) {
  const { record } = input
  if (
    record.provider !== 'antigravity' ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null
  ) {
    return
  }
  const { head } = activeProviderContext(record)
  if (
    !head ||
    head.handle.agent !== 'antigravity' ||
    head.handle.transport !== 'acp' ||
    !isSafeAntigravityConversationId(head.handle.nativeId)
  ) {
    return
  }
  return head.handle.nativeId
}

export async function reconcileAntigravityTranscriptHistory(
  input: StructuredAgentSessionGoneRun
): Promise<void> {
  const id = admittedSession(input)
  if (id) {
    await runReconcile(input, id)
  }
}

export async function proveAntigravityAdvance(input: Advance) {
  const id = admittedSession(input)
  return id ? runReconcile(input, id, input.settlement) : undefined
}

async function runReconcile(
  input: StructuredAgentSessionGoneRun,
  providerSessionId: string,
  settlement?: Advance['settlement']
) {
  const { record, journal } = input
  const deadline = Date.now() + TOTAL_DEADLINE_MS
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new Error('reconcile-deadline')),
    TOTAL_DEADLINE_MS
  )
  timer?.unref?.()
  const closed = () => controller.abort(input.signal?.reason)
  input.signal?.addEventListener('abort', closed, { once: true })
  try {
    input.signal?.throwIfAborted()
    input.assertCurrent?.()
    const identityKey = buildAtRestHistoryIdentityKey({
      sessionId: record.sessionId,
      runtime: record.location.executionHostId,
      provider: record.provider,
      home: JSON.stringify([record.launchedAccount?.accountHome, record.accountHome]),
      head: JSON.stringify([
        activeProviderContext(record).head?.handle,
        record.rewind?.operationId,
        record.rewind?.phase,
        record.providerContextBoundary?.operationId,
        settlement
      ]),
      incarnation: record.currentFence,
      epoch: journal.cursor().epoch
    })
    const boundary = settlement
      ? JSON.stringify([journal.cursor(), journal.physicalCursor()])
      : undefined
    const cached = getReconcileCacheEntry(record.sessionId)
    if (
      cached?.identityKey === identityKey &&
      (cached.outcome !== 'cooldown' || (cached.expiresAt ?? 0) > Date.now()) &&
      (cached.boundary === undefined || cached.boundary === boundary) &&
      (!cached.source || (await isSourceStillCurrent(cached.source, controller.signal)))
    ) {
      return cached.outcome === 'advanced' && cached.source
        ? recheckAntigravityAdvance(cached.source, deadline, input.signal)
        : undefined
    }

    const found = await findAntigravityTranscriptSource(
      record,
      providerSessionId,
      controller.signal
    )
    if (found.kind === 'changed') {
      return
    }
    if (found.kind === 'missing') {
      input.signal?.throwIfAborted()
      storeReconcileCooldown(record.sessionId, identityKey, 'missing')
      return
    }
    if (found.kind === 'too-large') {
      input.signal?.throwIfAborted()
      storeReconcileCooldown(record.sessionId, identityKey, found.cacheKey)
      input.logger.warn('Antigravity chat did not catch up on turns made outside it', {
        scope: 'antigravity-transcript-reconcile',
        sessionId: record.sessionId,
        reason: 'too-many-chunks'
      })
      return
    }
    const { source } = found
    const { handleChain } = activeProviderContext(record)
    const hasPriorConversation =
      handleChain.some((link) => link.handle.nativeId !== providerSessionId) ||
      record.forkedFrom !== undefined ||
      record.providerContextBoundary !== undefined ||
      record.providerHandoff !== undefined

    if (settlement && boundary) {
      const advanced = await waitForPromiseWithSignal(
        hasAntigravityAdvance({
          boundary,
          ...input,
          settlement,
          signal: controller.signal,
          source,
          identityKey,
          providerSessionId,
          hasPriorConversation
        }),
        controller.signal
      )
      return advanced ? recheckAntigravityAdvance(source, deadline, input.signal) : undefined
    }

    let cacheOutcome: 'ok' | 'cooldown' | null = null
    let comparedCursor: string | null = null
    const remainingMs = Math.max(1, deadline - Date.now())
    const outcome = await runHistoryCatchUp({
      agentName: 'Antigravity',
      scope: 'antigravity-transcript-reconcile',
      sessionId: record.sessionId,
      sink: createAtRestHistorySink(journal, record.currentFence, () =>
        isSourceStillCurrent(source, controller.signal)
      ),
      signal: controller.signal,
      ...(input.assertCurrent ? { assertCurrent: input.assertCurrent } : {}),
      timeoutMs: remainingMs,
      logger: input.logger,
      readView: (history, signal) =>
        readAntigravityJournalView({
          sessionId: record.sessionId,
          providerSessionId,
          hasPriorConversation,
          history,
          signal
        }),
      prepare: async ({ view, history, signal, check, yieldTurn, warn }) => {
        const baseline = await view()
        check()
        comparedCursor = reconcileCursorKey(baseline.physicalCursor)
        if (baseline.hasActiveWork) {
          return null
        }
        if (baseline.tooLarge) {
          cacheOutcome = 'ok'
          warn('journal-too-large')
          return null
        }
        const read = await readAntigravityTranscriptTurns({ source, signal, check, yieldTurn })
        check()
        if (!read.ok) {
          if (read.reason !== 'file-changed') {
            cacheOutcome = 'cooldown'
          }
          warn(read.reason)
          return null
        }
        if (read.turns.length === 0) {
          return null
        }
        const matched = matchAntigravityTranscript(baseline.journalTurns, read.turns)
        if (matched.alignmentBudgetExceeded) {
          cacheOutcome = 'cooldown'
          warn('alignment-budget-exceeded')
          return null
        }
        const { journalTurns, matchedPrefix } = matched
        let normalizePlans: Awaited<ReturnType<typeof planNormalizedAntigravityUserSteps>>
        try {
          normalizePlans = await planNormalizedAntigravityUserSteps({
            providerSessionId,
            epoch: baseline.physicalCursor.epoch,
            sequence: baseline.physicalCursor.sequence,
            journalTurns,
            transcriptTurns: read.turns,
            matchedPrefix,
            keptStepRevisions: baseline.keptStepRevisions,
            check
          })
        } catch (error) {
          if (error instanceof Error && error.message === 'too-large') {
            cacheOutcome = 'cooldown'
            warn('plan-too-large')
            return null
          }
          throw error
        }
        if (
          matchedPrefix === journalTurns.length &&
          matchedPrefix === read.turns.length &&
          normalizePlans.length === 0
        ) {
          cacheOutcome = 'ok'
          return null
        }
        const planned = await planAntigravityReconcileBatches({
          sessionId: record.sessionId,
          providerSessionId,
          isFullTranscript: source.isFullTranscript,
          baseline: { ...baseline, journalTurns },
          transcriptTurns: read.turns,
          matchedPrefix,
          preservedTurnItemIds: matched.preservedTurnItemIds,
          history,
          signal,
          check
        })
        if (planned.kind === 'cooldown') {
          cacheOutcome = 'cooldown'
          warn(planned.reason)
          return null
        }
        const allPlans = [...normalizePlans, ...planned.plans]
        if (allPlans.length === 0) {
          cacheOutcome = 'ok'
          return null
        }
        if (!(await isSourceStillCurrent(source, signal))) {
          warn('file-changed')
          return null
        }
        return allPlans
      }
    })

    if (
      outcome === 'committed' ||
      outcome === 'checked' ||
      (outcome === 'nothing' && cacheOutcome === 'ok')
    ) {
      const verifiedCursor =
        outcome === 'committed'
          ? reconcileCursorKey(journal.cursor())
          : (comparedCursor ?? reconcileCursorKey(journal.cursor()))
      if (!input.signal?.aborted && reconcileCursorKey(journal.cursor()) === verifiedCursor) {
        input.assertCurrent?.()
        storeReconcileSuccess(record.sessionId, identityKey, source)
      }
    } else if (
      !input.signal?.aborted &&
      (cacheOutcome === 'cooldown' || (outcome === 'skipped' && controller.signal.aborted))
    ) {
      storeReconcileCooldown(record.sessionId, identityKey, source.cacheKey, source)
    }
    return undefined
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', closed)
  }
}
