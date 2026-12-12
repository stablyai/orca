import { basename } from 'node:path'
import type { CachedConversation, Source } from './conversation-sources'
import { measureConversation, supplement, type Measurement } from './conversation-measurements'

// Follow the references themselves. A fork need not list every ancestor.
function orderConversations(sources: Iterable<CachedConversation>) {
  const groups = Map.groupBy(sources, (record) => record.id)
  const ordered: { sessionId: string; records: CachedConversation[] }[] = []
  const visited = new Set<string>()
  const stack = [...groups.keys()]
    .sort()
    .toReversed()
    .map((sessionId) => ({ sessionId, emit: false }))
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { sessionId, emit } = item
    const records = groups.get(sessionId)
    if (!records) {
      continue
    }
    if (emit) {
      ordered.push({ sessionId, records: records.sort((a, b) => a.path.localeCompare(b.path)) })
    } else if (!visited.has(sessionId)) {
      visited.add(sessionId)
      stack.push({ sessionId, emit: true })
      const parents = new Set(records.flatMap((row) => row.ancestorIds))
      for (const parent of [...parents].sort().toReversed()) {
        stack.push({ sessionId: parent, emit: false })
      }
    }
  }
  return ordered
}

export function conversationUsage(sources: Iterable<CachedConversation>, signal?: AbortSignal) {
  const coverage = { logSessions: 0, conflicts: 0, undated: 0 }
  const responses = new Map<string, Measurement>()
  const owned: { call: Measurement; sessionId: string; cwd: string | null }[] = []
  for (const { sessionId, records } of orderConversations(sources)) {
    signal?.throwIfAborted()
    const candidates = records
      .filter((r) => r.calls.length)
      .sort(
        (a, b) =>
          Number(b.database) - Number(a.database) ||
          Number(!!a.incomplete) - Number(!!b.incomplete) ||
          (a.database && b.database
            ? Math.max(b.mtimeMs, b.walMtimeMs) - Math.max(a.mtimeMs, a.walMtimeMs)
            : b.calls.length - a.calls.length) ||
          sourcePriority(a, b)
      )
    const source = candidates[0]
    if (!source) {
      continue
    }
    if (!source.database) {
      coverage.logSessions++
    }
    const result = measureConversation(source.calls)
    const cwd = source.cwd ?? records.find((r) => r.root === source.root && r.cwd)?.cwd ?? null
    let conflict =
      result.conflict ||
      (source.database &&
        candidates.some((r) => r !== source && r.database && !sameSnapshot(source, r)))
    for (const call of result.events) {
      const prior = call.responseId && responses.get(call.responseId)
      if (prior) {
        if (!supplement(prior, call)) {
          conflict = true
        }
        continue
      }
      if (call.responseId) {
        responses.set(call.responseId, call)
      }
      owned.push({ call, sessionId, cwd })
    }
    if (conflict) {
      coverage.conflicts++
    }
  }

  return { owned, coverage }
}

export function sourcePriority(a: Source, b: Source) {
  const rank = (s: Source) =>
    s.database ? 0 : basename(s.path).startsWith('transcript_full') ? 1 : 2
  return rank(a) - rank(b) || a.path.localeCompare(b.path)
}

function sameSnapshot(a: CachedConversation, b: CachedConversation) {
  return (
    a.calls.length === b.calls.length &&
    a.calls.every((call, index) => JSON.stringify(call) === JSON.stringify(b.calls[index]))
  )
}
