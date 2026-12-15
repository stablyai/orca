// Read-only positive-advance proof for idle Antigravity chats before retiring a warm child.

import { setImmediate } from 'node:timers/promises'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { activeProviderContext } from '../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { StructuredAgentSessionExternalHistoryAdvanceInput as AdvanceInput } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { withAtRestProofSignal } from '../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { readAntigravityJournalView } from './antigravity-transcript-journal-view'
import { isSourceStillCurrent } from './antigravity-transcript-reconcile'
import * as disc from './antigravity-transcript-source-discovery'
import * as match from './antigravity-transcript-turn-matching'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

type Src = disc.AntigravityTranscriptSource
type Entry = { key: string; source?: Src; stamp?: string; cleanSize?: number; expiresAt?: number }

const proofCache = new BoundedMap<string, Entry>({ maxEntries: 256 })
let cacheEpoch = 0

export const forgetAntigravityAdvanceProof = (id: string): void => {
  proofCache.delete(id)
  cacheEpoch++
}

export async function proveAntigravityExternalHistoryAdvance(
  input: AdvanceInput
): Promise<boolean> {
  const { record, journal, committedAt } = input
  const { head, handleChain } = activeProviderContext(record)
  const h = head?.handle
  const okLoc =
    record.provider === 'antigravity' &&
    record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    record.location.wslDistro === null
  if (
    !Number.isFinite(committedAt) ||
    committedAt <= 0 ||
    !okLoc ||
    h?.agent !== 'antigravity' ||
    h.transport !== 'acp' ||
    !isSafeAntigravityConversationId(h.nativeId)
  ) {
    return false
  }
  const pid = h.nativeId
  const cur = journal.cursor()
  const key = `${pid}\0${record.currentFence}\0${cur.epoch}:${cur.sequence}`
  const epoch = cacheEpoch
  return withAtRestProofSignal(input.signal, 10_000, async (signal) => {
    const check = () => (signal.throwIfAborted(), input.assertCurrent?.())
    const now = Date.now()
    const put = (e: Entry) => {
      if (epoch !== cacheEpoch || signal.aborted || input.signal?.aborted) {
        return
      }
      try {
        input.assertCurrent?.()
        proofCache.set(record.sessionId, e)
      } catch {}
    }
    const saveSrc = (s: Src, clean: boolean, prev?: number, cd = false) =>
      put({
        key,
        source: s,
        stamp: s.stamp,
        cleanSize: clean ? s.totalSize : prev,
        ...(cd || !s.isTopPriority ? { expiresAt: now + 30_000 } : {})
      })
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
    const c = proofCache.get(record.sessionId)
    const same = c?.key === key
    if (same && c) {
      if (!c.source && now < (c.expiresAt ?? 0)) {
        return false
      }
      if (c.source && (c.source.isTopPriority || now < (c.expiresAt ?? 0))) {
        const st = await disc.statAntigravitySource(c.source, signal)
        check()
        if (
          st?.stamp === c.stamp ||
          (st && c.source.isTopPriority && skipByStat({ ...c.source, ...st }, c.cleanSize))
        ) {
          return false
        }
      }
    }
    const found = await disc.findAntigravityTranscriptSource(record, pid, signal)
    check()
    if (found.kind !== 'found') {
      return (put({ key, expiresAt: now + 30_000 }), false)
    }
    const { source } = found
    const sameSrc = same && c?.source?.cacheKey === source.cacheKey
    const prev = sameSrc ? c.cleanSize : undefined
    if (
      (sameSrc && c.stamp === source.stamp && (source.isTopPriority || now < (c.expiresAt ?? 0))) ||
      skipByStat(source, prev)
    ) {
      return false
    }
    const hasPriorConversation =
      handleChain.some((l) => l.handle.nativeId !== pid) ||
      Boolean(record.forkedFrom || record.providerContextBoundary || record.providerHandoff)
    const base = await readAntigravityJournalView({
      sessionId: record.sessionId,
      providerSessionId: pid,
      hasPriorConversation,
      history: journal,
      signal
    }).catch((e: unknown) =>
      e instanceof Error && e.message === 'stale-history' ? null : Promise.reject(e)
    )
    check()
    if (!base || base.hasActiveWork || base.tooLarge) {
      return (base?.tooLarge && saveSrc(source, false, prev, true), false)
    }
    const read = await readAntigravityTranscriptTurns({
      source,
      signal,
      check,
      yieldTurn: () => setImmediate()
    })
    check()
    if (!read.ok || read.turns.length === 0) {
      return (
        (read.ok || read.reason !== 'file-changed') && saveSrc(source, false, prev, !read.ok), false
      )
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
      matched !== jTurns.length ||
      read.turns.length <= matched ||
      !last?.hasAssistText ||
      !(typeof at === 'number' && Number.isFinite(at) && at > committedAt)
    ) {
      return (saveSrc(source, false, prev), false)
    }
    const current = await isSourceStillCurrent(record, pid, found, signal)
    check()
    return current
  })
}
