// Reconciles an at-rest Antigravity chat journal against agy's transcript on disk when the
// conversation was rewound or continued externally (e.g. via `agy -r`), preserving untouched turns.

import { BoundedMap } from '../../shared/collections/bounded-map'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { activeProviderContext } from '../../shared/agent-session/conversation-context/agent-session-provider-context'
import { createAtRestHistorySink } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { runHistoryCatchUp } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionGoneRun } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { readAntigravityJournalView } from './antigravity-transcript-journal-view'
import { planAntigravityReconcileBatches } from './antigravity-transcript-reconcile-plan'
import { antigravityTurnsMatch } from './antigravity-transcript-turn-matching'
import {
  findAntigravityTranscriptSource,
  revalidateAntigravitySourceStamp,
  type AntigravityTranscriptSource
} from './antigravity-transcript-source-discovery'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

const RECONCILE_CONCURRENCY = new PrioritySemaphore(4)
const TOTAL_DEADLINE_MS = 10_000
const FAILURE_COOLDOWN_MS = 30_000
const MAX_CACHED_STAMPS = 512

type ReconcileCacheEntry = {
  source?: AntigravityTranscriptSource
  cacheKey: string
  stamp: string
  providerSessionId: string
  cursor: string
  boundaryKey: string
  outcome: 'ok' | 'cooldown'
  expiresAt?: number
}

const reconciledStamps = new BoundedMap<string, ReconcileCacheEntry>({
  maxEntries: MAX_CACHED_STAMPS
})
const inFlightReconciles = new Map<string, Promise<void>>()

function cursorKey(cursor: { epoch: string; sequence: number }): string {
  return `${cursor.epoch}:${cursor.sequence}`
}

async function readBoundaryKey(journal: StructuredAgentSessionGoneRun['journal']): Promise<string> {
  const [floor, newestTurn] = await Promise.all([
    journal.reads.contextFloor(),
    journal.reads.newestTurn()
  ])
  return `${floor?.sequence ?? 0}:${newestTurn?.turnId ?? ''}:${newestTurn?.state ?? ''}:${newestTurn?.outcome ?? ''}`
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

  const existing = inFlightReconciles.get(record.sessionId)
  if (existing) {
    await existing
    return
  }
  const work = runReconcile(input, head.handle.nativeId).finally(() => {
    if (inFlightReconciles.get(record.sessionId) === work) {
      inFlightReconciles.delete(record.sessionId)
    }
  })
  inFlightReconciles.set(record.sessionId, work)
  await work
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
  const release = await RECONCILE_CONCURRENCY.acquire(0, controller.signal).catch(() => null)
  if (!release) {
    clearTimeout(timer)
    input.logger.warn('reconciling Antigravity transcript timed out waiting for a read slot', {
      scope: 'antigravity-transcript-reconcile',
      sessionId: record.sessionId
    })
    return
  }

  try {
    input.assertCurrent?.()
    const now = Date.now()
    const currentCursor = cursorKey(journal.cursor())
    const cached = reconciledStamps.get(record.sessionId)

    // Fast path: revalidate only the cached source before running full multi-home discovery.
    if (cached && cached.providerSessionId === providerSessionId) {
      if (cached.outcome === 'cooldown' && !cached.source && (cached.expiresAt ?? 0) > now) {
        return
      }
      if (cached.source && (cached.outcome === 'cooldown' || cached.source.isFullTranscript)) {
        const revalidated = await revalidateAntigravitySourceStamp(cached.source, controller.signal)
        if (revalidated === cached.stamp) {
          if (cached.outcome === 'cooldown' && (cached.expiresAt ?? 0) > now) {
            return
          }
          if (cached.outcome === 'ok') {
            if (cached.cursor === currentCursor) {
              return
            }
            const boundary = await readBoundaryKey(journal)
            if (boundary === cached.boundaryKey) {
              reconciledStamps.set(record.sessionId, { ...cached, cursor: currentCursor })
              return
            }
          }
        }
      }
    }

    const found = await findAntigravityTranscriptSource(
      record,
      providerSessionId,
      controller.signal
    )
    if (found.kind === 'missing') {
      return
    }
    if (found.kind === 'too-large') {
      reconciledStamps.set(record.sessionId, {
        cacheKey: found.cacheKey,
        stamp: '',
        providerSessionId,
        cursor: currentCursor,
        boundaryKey: '',
        outcome: 'cooldown',
        expiresAt: now + FAILURE_COOLDOWN_MS
      })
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
      cached.providerSessionId === providerSessionId
    ) {
      if (cached.outcome === 'cooldown' && (cached.expiresAt ?? 0) > now) {
        return
      }
      if (cached.outcome === 'ok') {
        if (cached.cursor === currentCursor) {
          return
        }
        const boundary = await readBoundaryKey(journal)
        if (boundary === cached.boundaryKey) {
          reconciledStamps.set(record.sessionId, { ...cached, source, cursor: currentCursor })
          return
        }
      }
    }

    const { handleChain } = activeProviderContext(record)
    const hasPriorConversation =
      handleChain.some((link) => link.handle.nativeId !== providerSessionId) ||
      record.forkedFrom !== undefined ||
      record.providerContextBoundary !== undefined ||
      record.providerHandoff !== undefined

    let cacheOutcome: 'ok' | 'cooldown' | null = null
    const remainingMs = Math.max(1, deadline - Date.now())
    const outcome = await runHistoryCatchUp({
      agentName: 'Antigravity',
      scope: 'antigravity-transcript-reconcile',
      sessionId: record.sessionId,
      sink: createAtRestHistorySink(journal, record.currentFence),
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
        let matchedPrefix = 0
        const commonLength = Math.min(baseline.journalTurns.length, read.turns.length)
        while (
          matchedPrefix < commonLength &&
          antigravityTurnsMatch(baseline.journalTurns[matchedPrefix]!, read.turns[matchedPrefix]!)
        ) {
          matchedPrefix++
        }
        if (matchedPrefix === baseline.journalTurns.length && matchedPrefix === read.turns.length) {
          cacheOutcome = 'ok'
          return null
        }
        const planned = await planAntigravityReconcileBatches({
          sessionId: record.sessionId,
          providerSessionId,
          isFullTranscript: source.isFullTranscript,
          baseline,
          transcriptTurns: read.turns,
          matchedPrefix,
          history,
          signal,
          check
        })
        if (planned.kind === 'cooldown') {
          cacheOutcome = 'cooldown'
          warn(planned.reason)
          return null
        }
        if (planned.plans.length === 0) {
          cacheOutcome = 'ok'
          return null
        }
        return planned.plans
      }
    })

    if (
      outcome === 'committed' ||
      outcome === 'checked' ||
      (outcome === 'nothing' && cacheOutcome === 'ok')
    ) {
      const boundaryKey = await readBoundaryKey(journal).catch(() => '')
      reconciledStamps.set(record.sessionId, {
        source,
        cacheKey: source.cacheKey,
        stamp: source.stamp,
        providerSessionId,
        cursor: cursorKey(journal.cursor()),
        boundaryKey,
        outcome: 'ok'
      })
    } else if (
      cacheOutcome === 'cooldown' ||
      (outcome === 'skipped' && controller.signal.aborted)
    ) {
      reconciledStamps.set(record.sessionId, {
        source,
        cacheKey: source.cacheKey,
        stamp: source.stamp,
        providerSessionId,
        cursor: cursorKey(journal.cursor()),
        boundaryKey: '',
        outcome: 'cooldown',
        expiresAt: Date.now() + FAILURE_COOLDOWN_MS
      })
    }
  } finally {
    clearTimeout(timer)
    release()
  }
}
