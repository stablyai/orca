// Read-only positive-advance proof for idle Antigravity chats before retiring a warm child.

import { setImmediate } from 'node:timers/promises'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { activeProviderContext } from '../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { StructuredAgentSessionExternalHistoryAdvanceInput as AdvanceInput } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { withAtRestProofSignal } from '../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { readAntigravityJournalView } from './antigravity-transcript-journal-view'
import { forgetReconcileCacheEntry } from './antigravity-transcript-reconcile-cache'
import { isSourceStillCurrent } from './antigravity-transcript-reconcile'
import * as disc from './antigravity-transcript-source-discovery'
import * as match from './antigravity-transcript-turn-matching'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

type Src = disc.AntigravityTranscriptSource
type Entry = { key: string; source?: Src; cleanSize?: number; expiresAt?: number }

export function createAntigravityAdvanceProof() {
  const cache = new BoundedMap<string, Entry>({ maxEntries: 256 })
  return {
    proveExternalHistoryAdvance: (input: AdvanceInput) => proveAdvance(input, cache),
    forgetAtRestHistory: (id: string) => (cache.delete(id), forgetReconcileCacheEntry(id)),
    clearAdvanceProof: () => cache.clear()
  }
}

async function proveAdvance(
  input: AdvanceInput,
  cache: BoundedMap<string, Entry>
): Promise<boolean> {
  const { record, journal, committedAt } = input
  const { head, handleChain } = activeProviderContext(record)
  const h = head?.handle
  const valid =
    Number.isFinite(committedAt) &&
    committedAt > 0 &&
    record.provider === 'antigravity' &&
    record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    record.location.wslDistro === null &&
    h?.agent === 'antigravity' &&
    h.transport === 'acp' &&
    isSafeAntigravityConversationId(h.nativeId)
  if (!valid || !h) {
    return false
  }
  const pid = h.nativeId
  const cur = journal.cursor()
  const key = `${pid}\0${record.currentFence}\0${cur.epoch}:${cur.sequence}`
  const id = record.sessionId
  const cached = cache.get(id)
  const c = cached?.key === key ? cached : undefined
  const token = { ...c, key }
  cache.set(id, token)
  return withAtRestProofSignal(input.signal, 10_000, async (signal) => {
    const check = () => (signal.throwIfAborted(), input.assertCurrent?.())
    const now = Date.now()
    const put = (e: Entry) => {
      check()
      if (cache.get(id) === token) {
        cache.set(id, e)
      }
    }
    const saveSrc = (source: Src, clean: boolean, prev?: number) =>
      put({ key, source, cleanSize: clean ? source.totalSize : prev, expiresAt: now + 30_000 })
    const skipByStat = (s: Src, prev?: number) => {
      const reg = prev !== undefined && (s.totalSize === undefined || s.totalSize < prev)
      if (s.maxMtimeMs === undefined || s.maxMtimeMs <= committedAt) {
        return (saveSrc(s, !reg, prev), true)
      }
      if (prev !== undefined && (s.totalSize === undefined || s.totalSize <= prev)) {
        return (saveSrc(s, false, prev), true)
      }
      return false
    }
    check()
    const prior = c?.source
    if (prior?.isTopPriority || now < (c?.expiresAt ?? 0)) {
      if (!prior) {
        return false
      }
      const st = await disc.statAntigravitySource(prior, signal)
      check()
      if (
        st?.stamp === prior.stamp ||
        (st && prior.isTopPriority && skipByStat({ ...prior, ...st }, c?.cleanSize))
      ) {
        return false
      }
    }
    const found = await disc.findAntigravityTranscriptSource(record, pid, signal)
    check()
    if (found.kind !== 'found') {
      return (put({ key, expiresAt: now + 30_000 }), false)
    }
    const { source } = found
    const sameSrc =
      prior?.cacheKey === source.cacheKey &&
      prior.files.every((path, i) => source.files[i] === path)
    const prev = sameSrc ? c?.cleanSize : undefined
    if (sameSrc && prior.stamp === source.stamp) {
      saveSrc(source, false, prev)
      return false
    }
    if (skipByStat(source, prev)) {
      return false
    }
    const base = await readAntigravityJournalView({
      sessionId: record.sessionId,
      providerSessionId: pid,
      hasPriorConversation:
        handleChain.some((l) => l.handle.nativeId !== pid) ||
        Boolean(record.forkedFrom || record.providerContextBoundary || record.providerHandoff),
      history: journal,
      signal
    }).catch((e: unknown) =>
      e instanceof Error && e.message === 'stale-history' ? null : Promise.reject(e)
    )
    check()
    if (!base || base.hasActiveWork || base.tooLarge) {
      return (base?.tooLarge && saveSrc(source, false, prev), false)
    }
    const read = await readAntigravityTranscriptTurns({
      source,
      signal,
      check,
      yieldTurn: () => setImmediate()
    })
    check()
    if (!read.ok || read.turns.length === 0) {
      return ((read.ok || read.reason !== 'file-changed') && saveSrc(source, false, prev), false)
    }
    const jTurns = match.withoutUnrecordedAntigravitySteers(base.journalTurns, read.turns)
    const matched = match.findAntigravityReconcileMatchedPrefix(jTurns, read.turns)
    if (matched === jTurns.length && matched === read.turns.length) {
      return (saveSrc(source, true, prev), false)
    }
    const last = read.turns.at(-1)
    const at = last?.assistants.at(-1)?.observedAt
    if (
      !read.tailSettled ||
      matched === 0 ||
      matched !== jTurns.length ||
      read.turns.length <= matched ||
      !last?.hasAssistText ||
      !(typeof at === 'number' && Number.isFinite(at) && at > committedAt)
    ) {
      return (saveSrc(source, false, prev), false)
    }
    const verify = (s: AbortSignal) => isSourceStillCurrent(record, pid, found, s)
    input.onRevalidate?.(verify)
    const cur = await verify(signal)
    return (check(), cur)
  })
}
