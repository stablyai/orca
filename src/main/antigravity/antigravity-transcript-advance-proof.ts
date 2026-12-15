// Read-only positive-advance proof for idle Antigravity chats before retiring a warm child.

import { setImmediate } from 'node:timers/promises'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { activeProviderContext } from '../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { StructuredAgentSessionExternalHistoryAdvanceInput as AdvanceInput } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { withAtRestProofSignal } from '../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { readAntigravityJournalView } from './antigravity-transcript-journal-view'
import { isSourceStillCurrent } from './antigravity-transcript-reconcile'
import * as cache from './antigravity-transcript-reconcile-cache'
import * as disc from './antigravity-transcript-source-discovery'
import * as match from './antigravity-transcript-turn-matching'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

const PROOF_DEADLINE_MS = 10_000

/** Read-only proof that agy's transcript gained a completed external turn strictly newer than `committedAt`. */
export async function proveAntigravityExternalHistoryAdvance(
  input: AdvanceInput
): Promise<boolean> {
  const { record, journal, committedAt } = input
  const { head, handleChain } = activeProviderContext(record)
  const h = head?.handle
  if (
    !Number.isFinite(committedAt) ||
    committedAt <= 0 ||
    record.provider !== 'antigravity' ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null ||
    h?.agent !== 'antigravity' ||
    h.transport !== 'acp' ||
    !isSafeAntigravityConversationId(h.nativeId)
  ) {
    return false
  }
  const pid = h.nativeId
  return withAtRestProofSignal(input.signal, PROOF_DEADLINE_MS, async (signal) => {
    const check = () => (signal.throwIfAborted(), input.assertCurrent?.())
    check()
    const now = Date.now()
    const cursor = cache.reconcileCursorKey(journal.cursor())
    const cached = cache.getReconcileCacheEntry(record.sessionId)
    const same = cached?.providerSessionId === pid
    const noGrow = (sz?: number, base?: number) =>
      cached?.outcome === 'ok' && base !== undefined && sz !== undefined && sz <= base
    const clean = (s?: disc.AntigravityTranscriptSource) =>
      cached
        ? cache.matchesCleanReconcileCache(
            record.sessionId,
            cached,
            journal,
            cursor,
            now,
            s,
            input.signal
          )
        : Promise.resolve(false)
    if (same && cached) {
      if (cached.outcome === 'cooldown' && !cached.source && (cached.expiresAt ?? 0) > now) {
        return false
      }
      const st =
        cached.source && (cached.outcome === 'cooldown' || cached.source.isTopPriority)
          ? await disc.statAntigravitySource(cached.source, signal)
          : null
      check()
      if (
        st &&
        ((st.stamp === cached.stamp && (await clean())) ||
          st.maxMtimeMs <= committedAt ||
          noGrow(st.totalSize, cached.source?.totalSize))
      ) {
        return false
      }
    }
    const found = await disc.findAntigravityTranscriptSource(record, pid, signal)
    check()
    if (found.kind !== 'found') {
      if (!input.signal?.aborted) {
        cache.storeReconcileCooldown(
          record.sessionId,
          pid,
          found.kind === 'missing' ? 'missing' : found.cacheKey,
          cursor
        )
      }
      return false
    }
    const { source } = found
    if (
      same &&
      cached?.cacheKey === source.cacheKey &&
      ((cached.stamp === source.stamp && (await clean(source))) ||
        noGrow(source.totalSize, cached.source?.totalSize))
    ) {
      return false
    }
    const storeClean = async () => {
      const b = await cache.readReconcileBoundaryKey(journal).catch(() => '')
      if (!input.signal?.aborted && cache.reconcileCursorKey(journal.cursor()) === cursor) {
        cache.storeReconcileSuccess(record.sessionId, pid, source, cursor, b)
      }
    }
    if (source.maxMtimeMs === undefined || source.maxMtimeMs <= committedAt) {
      await storeClean()
      return false
    }
    const hasPriorConversation =
      handleChain.some((l) => l.handle.nativeId !== pid) ||
      Boolean(record.forkedFrom || record.providerContextBoundary || record.providerHandoff)
    const baseline = await readAntigravityJournalView({
      sessionId: record.sessionId,
      providerSessionId: pid,
      hasPriorConversation,
      history: journal,
      signal
    }).catch((err: unknown) =>
      err instanceof Error && err.message === 'stale-history' ? null : Promise.reject(err)
    )
    check()
    const read =
      baseline && !baseline.hasActiveWork && !baseline.tooLarge
        ? await readAntigravityTranscriptTurns({
            source,
            signal,
            check,
            yieldTurn: () => setImmediate()
          })
        : null
    check()
    if (!baseline || !read?.ok || read.turns.length === 0) {
      return false
    }
    const jTurns = match.withoutUnrecordedAntigravitySteers(baseline.journalTurns, read.turns)
    const matched = match.findAntigravityReconcileMatchedPrefix(jTurns, read.turns)
    if (matched === jTurns.length && matched === read.turns.length) {
      await storeClean()
      return false
    }
    const last = read.turns.at(-1)
    const assist = last?.assistants.at(-1)
    if (
      matched !== jTurns.length ||
      read.turns.length <= matched ||
      !last?.hasAssistText ||
      !assist ||
      last.user?.incomplete ||
      last.assistants.some((a) => a.incomplete) ||
      typeof assist.observedAt !== 'number' ||
      !Number.isFinite(assist.observedAt) ||
      assist.observedAt <= committedAt
    ) {
      return false
    }
    const stillCurrent = await isSourceStillCurrent(record, pid, found, signal)
    check()
    return stillCurrent
  })
}
