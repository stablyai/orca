import type { CachedConversation } from './conversation-sources'
import type { Reading } from './database-metadata'

function orderConversations(sources: Iterable<CachedConversation>) {
  const groups = Map.groupBy(sources, (record) => record.id)
  const ordered: CachedConversation[][] = []
  const visited = new Set<string>()
  const stack = [...groups.keys()]
    .sort()
    .toReversed()
    .map((id) => ({ id, emit: false }))
  for (let item = stack.pop(); item; item = stack.pop()) {
    const records = groups.get(item.id)
    if (!records) {
      continue
    }
    if (item.emit) {
      ordered.push(records)
    } else if (!visited.has(item.id)) {
      visited.add(item.id)
      stack.push({ ...item, emit: true })
      const parents = new Set(records.flatMap((r) => r.ancestorIds))
      for (const id of [...parents].sort().toReversed()) {
        stack.push({ id, emit: false })
      }
    }
  }
  return ordered
}

type Event = { call: Reading; sessionId: string; cwd: string | null }

export function conversationUsage(sources: Iterable<CachedConversation>) {
  const owned = new Map<string, Event>()
  const conflictingProjects = new Set<string>()
  // Forks copy past responses. Visit explicit parents first so the original project keeps them.
  for (const records of orderConversations(sources)) {
    for (const { id, cwd, readings } of records) {
      for (const reading of readings) {
        const existing = owned.get(reading.responseId)
        if (!existing) {
          owned.set(reading.responseId, { sessionId: id, cwd, call: { ...reading } })
          continue
        }
        // A fork's workspace cannot establish where its parent spent the tokens.
        if (existing.sessionId === id && cwd && !conflictingProjects.has(reading.responseId)) {
          if (existing.cwd && existing.cwd !== cwd) {
            conflictingProjects.add(reading.responseId)
            existing.cwd = null
          } else {
            existing.cwd = cwd
          }
        }
        // Steps supply dates and generations supply models for the same response.
        const { call } = existing
        call.timestamp ??= reading.timestamp
        call.model ??= reading.model
        if (call.outputTokens === reading.outputTokens) {
          call.reasoningOutputTokens ??= reading.reasoningOutputTokens
        }
      }
    }
  }
  return owned.values()
}
