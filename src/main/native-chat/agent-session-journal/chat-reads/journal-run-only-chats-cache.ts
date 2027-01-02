// Bounded cache of `run-only-chats` verdicts invalidated by every journal mutation affecting a chat.
import { BoundedMap } from '#shared/collections/bounded-map'
import type { JournalSqlMaintenance } from '../journal-sql-maintenance'
import type { JournalWriterEffect } from '../journal-writer-effects'
import type { JournalSqlRequest } from '../sql-writer/journal-sql-protocol'
import type { JournalRunOnlyChat } from './journal-sql-run-only-chats'

const RUN_ONLY_CHATS_CACHE_MAX = 4096

const MAINTENANCE_INVALIDATION: Record<
  JournalSqlMaintenance['kind'],
  'skip' | 'clear' | 'session'
> = {
  'import-page': 'session',
  'import-finish': 'session',
  'import-discard': 'session',
  'chat-discard': 'session',
  'domain-retired-prune': 'session',
  'prompt-eligibility-page': 'session',
  'fork-stage-page': 'clear',
  'legacy-retirement-state': 'skip',
  'legacy-retirement-reported': 'skip',
  'legacy-claims-absorb': 'skip',
  'legacy-originals-keep': 'skip',
  'legacy-retirement-save': 'skip',
  'legacy-compare-settle': 'skip',
  'legacy-copy-failed': 'skip',
  'records-install': 'skip',
  'wsl-workspace-rekey': 'skip',
  'fork-source-hold': 'skip',
  'fork-source-release': 'skip',
  'fork-stage-begin': 'skip',
  'fork-abort': 'skip',
  'outline-cache': 'skip',
  'projection-state': 'skip',
  'page-reclaim': 'skip',
  'compaction-state': 'skip',
  'compaction-complete': 'skip',
  'event-tail-prune': 'skip',
  'stored-output-compaction': 'skip',
  'stored-output-commit-prepared': 'skip',
  'derived-json-cleanup': 'skip',
  'connector-replies-fill': 'skip',
  'connector-replies-enqueue-filled': 'skip',
  'connector-replies-sent': 'skip',
  'connector-replies-discard-account': 'skip',
  'connector-replies-cut': 'skip',
  'connector-replies-recut': 'skip',
  'connector-replies-release': 'skip',
  'connector-replies-retry-hold': 'skip',
  'connector-replies-acknowledge': 'skip'
}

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
      const policy = MAINTENANCE_INVALIDATION[operation.kind]
      if (policy === 'skip') {
        return undefined
      }
      if (policy === 'clear') {
        return null
      }
      if (operation.kind === 'import-page') {
        return [operation.target.sessionId]
      }
      if (operation.kind === 'import-finish') {
        return [operation.header.sessionId]
      }
      return 'sessionId' in operation ? [operation.sessionId] : null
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
