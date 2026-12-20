import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  CODEX_TEXT_ITEM_TYPES,
  codexRelayContinuedItemId
} from '../../app-server/codex-relay-item-continuation'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readCodexNotificationThreadItem } from '../background-work/codex-subagent-activity'
import { codexStructuredItemKey } from '../items/codex-structured-item-stream-bounds'
import type { CodexStructuredItemStreams } from '../items/codex-structured-item-stream-contracts'
import {
  CODEX_ITEM_STREAM_TYPES,
  readCodexItemStreamRecord,
  readCodexItemStreamString
} from '../items/codex-structured-item-stream-events'
import { readCodexThreadItem, type CodexThreadItem } from '../items/codex-thread-item-identity'
import type { CodexStructuredSessionEvent } from '../session-lifecycle/codex-structured-session-state'
import { isCodexProviderRetryFrame } from './codex-provider-retry-row'
import { codexStreamCompletion, type CodexStreamCompletion } from './codex-final-answer-replay'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexActiveJournalItem,
  type CodexJournalTranslationAdmission
} from './codex-structured-journal-contracts'
import {
  appendCodexLifecycleTombstone,
  publishCodexLifecycle
} from './codex-structured-journal-sink'
import type { CodexTurnOrdinals } from './codex-turn-ordinals'

export type OpenCodexTextItem = {
  threadId: string
  turnId: string | null
  itemId: string
  type: string
  identity: AgentJournalItemIdentity
  persisted: boolean
  /** Open when Codex announced a retry; discarded once the next attempt produces output. */
  abandoned: boolean
}

type OpenCodexTextThread = {
  /** By item id, so a delta (which may carry no turn) is matched without resolving its turn. */
  items: Map<string, OpenCodexTextItem>
  /** By turn id, then item id. */
  turns: Map<string | null, Map<string, OpenCodexTextItem>>
}

type NotificationEvent = Extract<CodexStructuredSessionEvent, { type: 'notification' }>

export type CodexOpenTextItemsStore = {
  streams: Pick<CodexStructuredItemStreams, 'forget' | 'handle'>
  activeItems: Map<string, CodexActiveJournalItem>
  identities: Map<string, AgentJournalItemIdentity>
  ordinals: CodexTurnOrdinals
}

const SUPERSEDING_TEXT_TYPES: ReadonlySet<string> = new Set(['agentMessage', 'plan'])
const TEXT_DELTA_TYPES: ReadonlyMap<string, string> = new Map(
  Object.entries(CODEX_ITEM_STREAM_TYPES).filter(([, type]) => CODEX_TEXT_ITEM_TYPES.has(type))
)

/** Tracks uncompleted live model text items so retried or superseded drafts are discarded. */
export class CodexOpenTextItems {
  /** By raw thread id; these keys never leave this class, so they need no encoding. */
  private readonly threads = new Map<string, OpenCodexTextThread>()

  constructor(
    private readonly store: CodexOpenTextItemsStore,
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly activeTurn: (threadId: string) => string | null,
    private readonly historyImport?: true
  ) {}

  note(
    threadId: string,
    turnId: string | null,
    item: CodexThreadItem,
    identity: AgentJournalItemIdentity,
    persisted: boolean
  ): void {
    if (this.historyImport || !CODEX_TEXT_ITEM_TYPES.has(item.type) || isAsyncDelivery(item)) {
      return
    }
    const existing = this.threads.get(threadId)?.items.get(item.id)
    if (existing && existing.turnId !== turnId) {
      this.delete(threadId, item.id)
    }
    let thread = this.threads.get(threadId)
    if (!thread) {
      thread = { items: new Map(), turns: new Map() }
      this.threads.set(threadId, thread)
    }
    let turn = thread.turns.get(turnId)
    if (!turn) {
      turn = new Map()
      thread.turns.set(turnId, turn)
    }
    const entry: OpenCodexTextItem = {
      threadId,
      turnId,
      itemId: item.id,
      type: item.type,
      identity,
      persisted: existing?.persisted === true || persisted,
      abandoned: false
    }
    thread.items.set(item.id, entry)
    turn.set(item.id, entry)
  }

  markPersisted(threadId: string, itemId: string): void {
    const entry = this.threads.get(threadId)?.items.get(itemId)
    if (entry) {
      entry.persisted = true
    }
  }

  delete(threadId: string, itemId: string): void {
    const thread = this.threads.get(threadId)
    const entry = thread?.items.get(itemId)
    if (!thread || !entry) {
      return
    }
    thread.items.delete(itemId)
    const turn = thread.turns.get(entry.turnId)
    if (turn?.delete(itemId) && turn.size === 0) {
      thread.turns.delete(entry.turnId)
    }
    if (thread.items.size === 0) {
      this.threads.delete(threadId)
    }
  }

  forgetTurn(threadId: string, turnId: string): void {
    const thread = this.threads.get(threadId)
    const turn = thread?.turns.get(turnId)
    if (!thread || !turn) {
      return
    }
    for (const itemId of turn.keys()) {
      thread.items.delete(itemId)
    }
    thread.turns.delete(turnId)
    if (thread.items.size === 0) {
      this.threads.delete(threadId)
    }
  }

  clear(): void {
    this.threads.clear()
  }

  handleStream(event: NotificationEvent): {
    handled: boolean
    admission: CodexJournalTranslationAdmission
  } {
    const thread = this.threads.get(event.threadId)
    const itemType = thread ? TEXT_DELTA_TYPES.get(event.method) : undefined
    if (thread && itemType) {
      const itemId = readCodexItemStreamString(readCodexItemStreamRecord(event.params), 'itemId')
      // A tracked item already discarded what it replaces when it was noted.
      if (itemId && !thread.items.has(itemId)) {
        const turnId = this.turnIdOf(event)
        const admission = this.discardReplaced(event.threadId, turnId, itemType, itemId)
        if (!admission.accepted) {
          return { handled: true, admission }
        }
      }
    }
    return this.store.streams.handle(event.threadId, event.method, event.params)
  }

  prepareForFlush(event: NotificationEvent): CodexJournalTranslationAdmission & {
    completion?: CodexStreamCompletion
  } {
    if (!this.threads.has(event.threadId) && event.method !== 'item/completed') {
      return CODEX_JOURNAL_ADMITTED
    }
    if (isCodexProviderRetryFrame(event)) {
      this.markAbandoned(event.threadId, this.turnIdOf(event))
      return CODEX_JOURNAL_ADMITTED
    }
    if (event.method !== 'item/started' && event.method !== 'item/completed') {
      return CODEX_JOURNAL_ADMITTED
    }
    const item = readCodexNotificationThreadItem(event.params, readCodexThreadItem)
    const turnId = this.turnIdOf(event)
    // A steer cuts the open reply off: settle it as interrupted rather than superseding it.
    if (item?.type === 'userMessage') {
      if (turnId !== null) {
        this.forgetTurn(event.threadId, turnId)
      }
      return CODEX_JOURNAL_ADMITTED
    }
    // Async deliveries (send_message_to_user_async) arrive while the model's own reply streams.
    if (!item || isAsyncDelivery(item)) {
      return CODEX_JOURNAL_ADMITTED
    }
    if (event.method === 'item/started') {
      return this.discardReplaced(event.threadId, turnId, item.type, item.id)
    }
    if (item.type === 'agentMessage' && turnId) {
      const turn = this.threads.get(event.threadId)?.turns.get(turnId)
      if (!turn && this.activeTurn(event.threadId) !== turnId) {
        this.store.ordinals.prepareLateCompletion(event.threadId, turnId)
      }
      const completion = turn && codexStreamCompletion(this.store, event, turnId, item, turn)
      if (completion) {
        return { accepted: true, completion }
      }
    }
    return SUPERSEDING_TEXT_TYPES.has(item.type)
      ? this.discardReplaced(event.threadId, turnId, item.type, item.id, false)
      : CODEX_JOURNAL_ADMITTED
  }

  private turnIdOf(event: NotificationEvent): string | null {
    return readCodexTurnId(event.params) ?? this.activeTurn(event.threadId)
  }

  private markAbandoned(threadId: string, turnId: string | null): void {
    const turn = this.threads.get(threadId)?.turns.get(turnId)
    for (const entry of turn?.values() ?? []) {
      entry.abandoned = true
    }
  }

  /** Output for `itemId` replaces this turn's retry-abandoned drafts and any same-type draft. */
  private discardReplaced(
    threadId: string,
    turnId: string | null,
    itemType: string,
    itemId: string,
    newOutput = true
  ): CodexJournalTranslationAdmission {
    const turn = this.threads.get(threadId)?.turns.get(turnId)
    if (!turn) {
      return CODEX_JOURNAL_ADMITTED
    }
    const supersedes = turnId !== null && SUPERSEDING_TEXT_TYPES.has(itemType)
    const matches: OpenCodexTextItem[] = []
    for (const entry of turn.values()) {
      if (
        ((newOutput && entry.abandoned) || (supersedes && entry.type === itemType)) &&
        !continues(entry.itemId, itemId)
      ) {
        matches.push(entry)
      }
    }
    return this.discard(matches)
  }

  private discard(matches: readonly OpenCodexTextItem[]): CodexJournalTranslationAdmission {
    if (matches.length === 0) {
      return CODEX_JOURNAL_ADMITTED
    }
    let tombstoned = false
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const entry = matches[i]!
      if (entry.persisted) {
        const admission = appendCodexLifecycleTombstone(this.sink, entry.identity)
        if (!admission.accepted) {
          return admission
        }
        tombstoned = true
      }
      const key = codexStructuredItemKey(entry.threadId, entry.itemId)
      this.store.streams.forget(entry.threadId, entry.itemId)
      this.store.activeItems.delete(key)
      this.store.identities.delete(key)
      this.delete(entry.threadId, entry.itemId)
      if (entry.turnId !== null) {
        const { threadId, turnId, itemId } = entry
        const original = entry.type === 'agentMessage' ? codexRelayContinuedItemId(itemId) : null
        // A renamed end replaces a cut stream's reservation, never a known snapshot row.
        if (
          !original ||
          this.store.ordinals.position(threadId, turnId, original)?.source === 'relay'
        ) {
          this.store.ordinals.release(threadId, turnId, original ?? itemId)
        }
      }
    }
    return tombstoned ? publishCodexLifecycle(this.sink) : CODEX_JOURNAL_ADMITTED
  }
}

/** True for the same item, or a relay continuation of it. */
function continues(a: string, b: string): boolean {
  return a === b || codexRelayContinuedItemId(a) === b || codexRelayContinuedItemId(b) === a
}

function isAsyncDelivery(item: CodexThreadItem): boolean {
  return item.delivery === 'async'
}
