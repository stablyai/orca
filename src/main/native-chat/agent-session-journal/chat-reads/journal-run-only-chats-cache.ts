// Bounded cache of `run-only-chats` verdicts invalidated by every journal mutation affecting a chat.
import { BoundedMap } from '#shared/collections/bounded-map'
import type { JournalWriterEffect } from '../journal-writer-effects'
import type { JournalSqlRequest } from '../sql-writer/journal-sql-protocol'
import type { JournalRunOnlyChat } from './journal-sql-run-only-chats'

const RUN_ONLY_CHATS_CACHE_MAX = 4096

function queueDeleteSessionIds(effects?: readonly JournalWriterEffect[]): string[] {
  if (!effects?.length) {
    return []
  }
  const ids: string[] = []
  for (const effect of effects) {
    if (effect.kind === 'queue-delete') {
      ids.push(effect.sessionId)
    }
  }
  return ids
}

/** Sessions whose `run-only-chats` verdict `command` may change: `null` clears all, `undefined` skips. */
export function journalRunOnlyInvalidationTarget(
  command: JournalSqlRequest['command']
): readonly string[] | null | undefined {
  switch (command.type) {
    case 'close':
    case 'promote':
    case 'stored-output-writes':
    case 'text-tail-writes':
    case 'start-deferred-indexes':
      return undefined
    case 'write':
      return command.command.forkInstall
        ? null
        : [command.command.target.sessionId, ...queueDeleteSessionIds(command.command.effects)]
    case 'effects': {
      const ids = queueDeleteSessionIds(command.effects)
      return ids.length > 0 ? ids : undefined
    }
    case 'maintenance': {
      const { operation } = command
      switch (operation.kind) {
        case 'import-page':
          return [operation.target.sessionId]
        case 'import-finish':
          return [operation.header.sessionId]
        case 'import-discard':
        case 'chat-discard':
        case 'domain-retired-prune':
        case 'prompt-eligibility-page':
          return [operation.sessionId]
        case 'fork-stage-page':
          return null
        case 'legacy-retirement-state':
        case 'legacy-retirement-reported':
        case 'legacy-claims-absorb':
        case 'legacy-originals-keep':
        case 'legacy-retirement-save':
        case 'legacy-compare-settle':
        case 'legacy-copy-failed':
        case 'records-install':
        case 'wsl-workspace-rekey':
        case 'fork-source-hold':
        case 'fork-source-release':
        case 'fork-stage-begin':
        case 'fork-abort':
        case 'outline-cache':
        case 'projection-state':
        case 'page-reclaim':
        case 'compaction-state':
        case 'compaction-complete':
        case 'event-tail-prune':
        case 'stored-output-compaction':
        case 'stored-output-commit-prepared':
        case 'derived-json-cleanup':
        case 'connector-replies-fill':
        case 'connector-replies-enqueue-filled':
        case 'connector-replies-sent':
        case 'connector-replies-discard-account':
        case 'connector-replies-cut':
        case 'connector-replies-recut':
        case 'connector-replies-release':
        case 'connector-replies-retry-hold':
        case 'connector-replies-acknowledge':
          return undefined
      }
    }
  }
}

export class JournalRunOnlyChatsCache {
  private readonly entries: BoundedMap<string, JournalRunOnlyChat | null>
  private readonly droppedAt = new Map<string, number>()
  private epoch = 0
  private clearedAt = 0

  constructor(private readonly maxEntries = RUN_ONLY_CHATS_CACHE_MAX) {
    this.entries = new BoundedMap({ maxEntries })
  }

  async read(
    sessionIds: readonly string[],
    readFresh: (missing: readonly string[]) => Promise<Map<string, JournalRunOnlyChat>>
  ): Promise<Map<string, JournalRunOnlyChat>> {
    const result = new Map<string, JournalRunOnlyChat>()
    if (sessionIds.length === 0) {
      return result
    }
    const missing: string[] = []
    const seen = new Set<string>()
    for (const id of sessionIds) {
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      const cached = this.entries.get(id)
      if (cached !== undefined) {
        if (cached !== null) {
          result.set(id, { ...cached })
        }
      } else {
        missing.push(id)
      }
    }
    if (missing.length === 0) {
      return result
    }
    const started = this.epoch
    const fresh = await readFresh(missing)
    for (const [id, chat] of fresh) {
      result.set(id, chat)
    }
    if (this.clearedAt <= started) {
      for (const id of missing) {
        if ((this.droppedAt.get(id) ?? 0) <= started) {
          const chat = fresh.get(id)
          this.entries.set(id, chat ? { ...chat } : null)
        }
      }
    }
    return result
  }

  /** Drops specific sessions or, on `null`, every cached entry. */
  invalidate(sessionIds: readonly string[] | null): void {
    this.epoch += 1
    if (sessionIds === null) {
      this.entries.clear()
      this.droppedAt.clear()
      this.clearedAt = this.epoch
      return
    }
    for (const sessionId of sessionIds) {
      this.entries.delete(sessionId)
      this.droppedAt.set(sessionId, this.epoch)
    }
    if (this.droppedAt.size > this.maxEntries) {
      this.droppedAt.clear()
      this.clearedAt = this.epoch
    }
  }
}
