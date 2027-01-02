// Reconciles an at-rest Antigravity chat journal against agy's transcript on disk when the
// conversation was rewound or continued externally (e.g. via `agy -r`), preserving untouched turns.

import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { runHistoryCatchUp } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { readAntigravityJournalView } from './antigravity-transcript-journal-view'
import {
  getReconcileCacheEntry,
  matchesCleanReconcileCache,
  readReconcileBoundaryKey,
  reconcileCursorKey,
  storeReconcileCooldown,
  storeReconcileSuccess
} from './antigravity-transcript-reconcile-cache'
import { planDiscardedAntigravitySteps } from './antigravity-transcript-discarded-steps'
import { planAntigravityReconcileBatches } from './antigravity-transcript-reconcile-plan'
import {
  findAntigravityTranscriptSource,
  revalidateAntigravitySourceStamp
} from './antigravity-transcript-source-discovery'
import { planNormalizedAntigravityUserSteps } from './antigravity-transcript-prompt-digests'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import { antigravityRewindIsConfirmed } from './antigravity-transcript-turn-matching'
import { foldImageOnlyTranscriptTurns } from './antigravity-transcript-turn-overlay'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

// The host's at-rest scheduler holds the read permit and keeps one flight per chat.
const TOTAL_DEADLINE_MS = 10_000

async function isSourceStillCurrent(
  record: StructuredAgentSessionGoneRun['record'],
  providerSessionId: string,
  source: Awaited<ReturnType<typeof findAntigravityTranscriptSource>> & { kind: 'found' },
  signal: AbortSignal
): Promise<boolean> {
  if (source.source.isTopPriority) {
    return (await revalidateAntigravitySourceStamp(source.source, signal)) === source.source.stamp
  }
  const latest = await findAntigravityTranscriptSource(record, providerSessionId, signal)
  return (
    latest.kind === 'found' &&
    latest.source.cacheKey === source.source.cacheKey &&
    latest.source.stamp === source.source.stamp
  )
}

export async function reconcileAntigravityTranscriptHistory(
  input: StructuredAgentSessionGoneRun
): Promise<void> {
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
  await runReconcile(input, head.handle.nativeId)
}

async function runReconcile(
  input: StructuredAgentSessionGoneRun,
  providerSessionId: string
): Promise<void> {
  const { record, journal } = input
  const deadline = Date.now() + TOTAL_DEADLINE_MS
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new Error('reconcile-deadline')),
    TOTAL_DEADLINE_MS
  )
  timer.unref?.()
  const closed = () => controller.abort(input.signal?.reason)
  input.signal?.addEventListener('abort', closed, { once: true })
  try {
    input.signal?.throwIfAborted()
    input.assertCurrent?.()
    const now = Date.now()
    const currentCursor = reconcileCursorKey(journal.cursor())
    const cached = getReconcileCacheEntry(record.sessionId)

    // Fast path: revalidate only when no higher-priority source could mask the cached entry.
    if (cached && cached.providerSessionId === providerSessionId) {
      if (cached.outcome === 'cooldown' && !cached.source && (cached.expiresAt ?? 0) > now) {
        return
      }
      if (cached.source && (cached.outcome === 'cooldown' || cached.source.isTopPriority)) {
        const revalidated = await revalidateAntigravitySourceStamp(cached.source, controller.signal)
        if (
          revalidated === cached.stamp &&
          (await matchesCleanReconcileCache(
            record.sessionId,
            cached,
            journal,
            currentCursor,
            now,
            undefined,
            input.signal
          ))
        ) {
          return
        }
      }
    }

    const found = await findAntigravityTranscriptSource(
      record,
      providerSessionId,
      controller.signal
    )
    if (found.kind === 'missing') {
      input.signal?.throwIfAborted()
      storeReconcileCooldown(record.sessionId, providerSessionId, 'missing', currentCursor)
      return
    }
    if (found.kind === 'too-large') {
      input.signal?.throwIfAborted()
      storeReconcileCooldown(record.sessionId, providerSessionId, found.cacheKey, currentCursor)
      input.logger.warn('Antigravity chat did not catch up on turns made outside it', {
        scope: 'antigravity-transcript-reconcile',
        sessionId: record.sessionId,
        reason: 'too-many-chunks'
      })
      return
    }
    const { source } = found
    if (
      cached &&
      cached.cacheKey === source.cacheKey &&
      cached.stamp === source.stamp &&
      cached.providerSessionId === providerSessionId &&
      (await matchesCleanReconcileCache(
        record.sessionId,
        cached,
        journal,
        currentCursor,
        now,
        source,
        input.signal
      ))
    ) {
      return
    }

    const { handleChain } = activeProviderContext(record)
    const hasPriorConversation =
      handleChain.some((link) => link.handle.nativeId !== providerSessionId) ||
      record.forkedFrom !== undefined ||
      record.providerContextBoundary !== undefined ||
      record.providerHandoff !== undefined

    let cacheOutcome: 'ok' | 'cooldown' | null = null
    let comparedCursor: string | null = null
    const remainingMs = Math.max(1, deadline - Date.now())
    const outcome = await runHistoryCatchUp({
      agentName: 'Antigravity',
      scope: 'antigravity-transcript-reconcile',
      sessionId: record.sessionId,
      sink: createAtRestHistorySink(input, () =>
        isSourceStillCurrent(record, providerSessionId, found, controller.signal)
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
          cacheOutcome = 'cooldown'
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
        let transcriptTurns = read.turns
        let matched = matchAntigravityTranscript(baseline.journalTurns, transcriptTurns)
        if (
          matched.matchedPrefix < matched.journalTurns.length &&
          read.turns.some((turn) => turn.user?.fullText === '')
        ) {
          // A chat saved without its image-only prompts must not look rewound.
          const foldedTurns = foldImageOnlyTranscriptTurns(read.turns)
          const folded = matchAntigravityTranscript(baseline.journalTurns, foldedTurns)
          const unmatched = (match: typeof matched) =>
            match.journalTurns.length - match.matchedPrefix
          const gain = unmatched(matched) - unmatched(folded)
          if (
            gain > 0 ||
            (gain === 0 &&
              !antigravityRewindIsConfirmed(folded.journalTurns, foldedTurns, folded.matchedPrefix))
          ) {
            transcriptTurns = foldedTurns
            matched = folded
          }
        }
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
            transcriptTurns,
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
        const planInput = {
          sessionId: record.sessionId,
          providerSessionId,
          isFullTranscript: source.isFullTranscript,
          baseline: { ...baseline, journalTurns },
          transcriptTurns,
          matchedPrefix,
          preservedTurnItemIds: matched.preservedTurnItemIds,
          history,
          signal,
          check
        }
        const repairs = [...normalizePlans, ...(await planDiscardedAntigravitySteps(planInput))]
        if (
          matchedPrefix === journalTurns.length &&
          matchedPrefix === transcriptTurns.length &&
          repairs.length === 0
        ) {
          cacheOutcome = 'ok'
          return null
        }
        const planned = await planAntigravityReconcileBatches(planInput)
        if (planned.kind === 'cooldown') {
          cacheOutcome = 'cooldown'
          warn(planned.reason)
          return null
        }
        const allPlans = [...repairs, ...planned.plans]
        if (allPlans.length === 0) {
          cacheOutcome = 'ok'
          return null
        }
        if (!(await isSourceStillCurrent(record, providerSessionId, found, signal))) {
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
      const boundaryKey = await readReconcileBoundaryKey(journal).catch(() => '')
      // A chat closed mid-flight keeps no stamp from it.
      if (!input.signal?.aborted && reconcileCursorKey(journal.cursor()) === verifiedCursor) {
        storeReconcileSuccess(
          record.sessionId,
          providerSessionId,
          source,
          verifiedCursor,
          boundaryKey
        )
      }
    } else if (
      !input.signal?.aborted &&
      (cacheOutcome === 'cooldown' || (outcome === 'skipped' && controller.signal.aborted))
    ) {
      storeReconcileCooldown(
        record.sessionId,
        providerSessionId,
        source.cacheKey,
        reconcileCursorKey(journal.cursor()),
        source
      )
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', closed)
  }
}
