import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { codexRelayContinuedItemId } from '../../app-server/codex-relay-item-continuation'
import {
  readCodexTurnId,
  readCodexTurnStatus
} from '../../app-server/codex-structured-thread-facts'
import {
  codexStructuredItemKey,
  MAX_CODEX_ITEM_STREAM_RETAINED_BYTES
} from '../items/codex-structured-item-stream-bounds'
import {
  codexTurnItemKey,
  readCodexThreadItem,
  type CodexThreadItem
} from '../items/codex-thread-item-identity'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexActiveJournalItem,
  type CodexJournalTranslator
} from './codex-structured-journal-contracts'
import type { CodexJournalItems } from './codex-structured-journal-items'
import { MAX_CODEX_ACTIVE_ITEMS } from './codex-structured-journal-limits'

type Handle = CodexJournalTranslator['handle']
type Notification = Extract<Parameters<Handle>[0], { type: 'notification' }>
const DELTA = 'item/agentMessage/delta'

type Replay = {
  original: CodexActiveJournalItem
  id: string
  text: string
  bytes: number
  frames: Notification[]
}

function plainAnswer(item: CodexThreadItem): boolean {
  return (
    item.type === 'agentMessage' &&
    (item.phase == null || item.phase === 'final_answer') &&
    item.delivery == null &&
    item.questions == null &&
    item.content == null
  )
}

function candidate(
  items: CodexJournalItems,
  threadId: string,
  turnId: string,
  id: string
): Replay | undefined {
  const key = codexStructuredItemKey(threadId, id)
  if (items.activeItems.has(key)) {
    return
  }
  const known = items.identities.get(key)
  if (known && (known.provider !== 'codex' || known.turnId === turnId)) {
    return
  }
  if (
    items.identities.has(codexTurnItemKey(threadId, turnId, id)) ||
    codexRelayContinuedItemId(id)
  ) {
    return
  }
  let original: CodexActiveJournalItem | undefined
  for (const active of items.activeItems.values()) {
    if (active.threadId !== threadId || active.turnId !== turnId) {
      continue
    }
    if (active.item.type === 'agentMessage') {
      if (original || active.identity.provider !== 'codex' || !plainAnswer(active.item)) {
        return
      }
      original = active
    }
  }
  if (original?.startedAt === undefined || original.item.text) {
    return
  }
  const saved = items.streams.snapshot(threadId, original.item.id)
  return saved?.text && !saved.truncated
    ? { original, id, text: saved.text, bytes: saved.observedBytes, frames: [] }
    : undefined
}

/** At most a start, a single matching prefix of the existing snapshot and a completion. */
function hold(replay: Replay, event: Notification, item: CodexThreadItem | null): boolean {
  const { frames, text } = replay
  const last = frames.at(-1)
  if (event.method === DELTA) {
    const delta = readString(readRecord(event.params), 'delta')
    const prefix = last?.method === DELTA ? readString(readRecord(last.params), 'delta') : null
    const offset = prefix?.length ?? 0
    if (last?.method === 'item/completed' || !delta || !text.startsWith(delta, offset)) {
      return false
    }
    if (prefix) {
      frames.pop()
    }
    const params = { ...readRecord(event.params), delta: text.slice(0, offset + delta.length) }
    frames.push({ ...event, params })
    return true
  }
  if (
    !item ||
    !plainAnswer(item) ||
    (item.phase ?? null) !== (replay.original.item.phase ?? null)
  ) {
    return false
  }
  if (last?.method === 'item/completed') {
    return item.text === text
  }
  if (event.method === 'item/started') {
    if (last || (item.text && item.text !== text)) {
      return false
    }
  } else if (item.text !== text) {
    return false
  }
  // Share the retained stream rather than keeping a second full copy of the answer.
  const params = {
    ...readRecord(event.params),
    item: { ...item, text: item.text ? text : item.text }
  }
  frames.push({ ...event, params })
  return true
}

function match(
  items: CodexJournalItems,
  event: Notification,
  pending?: Replay
): Replay | undefined {
  const { activeItems } = items
  const { threadId, method, params } = event
  const record = readRecord(params)
  const item = readCodexThreadItem(record.item)
  const id = method === DELTA ? readString(record, 'itemId') : item?.id
  if (!id || !activeItems.size || (item && item.type !== 'agentMessage')) {
    return
  }
  // Most deltas are for the only open item. Avoid rebuilding its key on every token.
  if (!pending && activeItems.size === 1 && activeItems.values().next().value?.item.id === id) {
    return
  }
  const turnId = readCodexTurnId(params)
  if (!turnId) {
    return
  }
  const replay = pending ?? candidate(items, threadId, turnId, id)
  return replay?.id === id && replay.original.turnId === turnId && hold(replay, event, item)
    ? replay
    : undefined
}

function confirmed(replay: Replay, { method, params }: Notification): boolean {
  if (
    method !== 'turn/completed' ||
    replay.frames.at(-1)?.method !== 'item/completed' ||
    readCodexTurnId(params) !== replay.original.turnId ||
    readCodexTurnStatus(params) !== 'completed'
  ) {
    return false
  }
  // Summaries can omit earlier messages. A separate completion of the original always wins.
  const { items } = readRecord(readRecord(params).turn)
  if (!Array.isArray(items) || !items.length) {
    return true
  }
  const final = readCodexThreadItem(items.find((item) => readRecord(item).id === replay.id))
  return (
    final?.text === replay.text &&
    plainAnswer(final) &&
    !items.some((item) => readRecord(item).id === replay.original.item.id)
  )
}

/** A second id can replay a still-open answer. Defer its ordinal while it matches. */
export class CodexFinalAnswerReplays {
  private readonly pending = new Map<string, Replay>()
  private readonly release: Notification[] = []
  private retainedBytes = 0

  constructor(private readonly items: CodexJournalItems) {}

  clear(): void {
    this.pending.clear()
    this.release.length = 0
    this.retainedBytes = 0
  }

  wrap(forward: Handle): Handle {
    return (event) => {
      if (event.type === 'notification' && !this.release.length) {
        const admission = this.observe(event, forward)
        if (admission) {
          return admission
        }
      }
      if (event.type === 'ended') {
        for (const replay of this.pending.values()) {
          this.release.push(...replay.frames)
        }
        this.pending.clear()
        this.retainedBytes = 0
      }
      // A retry must start at the first frame the journal did not accept.
      while (this.release.length) {
        const result = forward(this.release[0])
        if (!result.accepted) {
          return result
        }
        this.release.shift()
      }
      return forward(event)
    }
  }

  private observe(event: Notification, forward: Handle): ReturnType<Handle> | undefined {
    const { method, threadId } = event
    const previous = this.pending.get(threadId)
    if (method === 'item/started' || method === 'item/completed' || method === DELTA) {
      const replay = match(this.items, event, previous)
      if (replay) {
        return previous || this.retain(threadId, replay) ? CODEX_JOURNAL_ADMITTED : undefined
      }
    } else if (
      method !== 'turn/completed' &&
      method !== 'turn/started' &&
      method !== 'thread/closed'
    ) {
      return
    }
    if (!previous) {
      return
    }
    const { original, id } = previous
    if (
      confirmed(previous, event) &&
      this.items.streams.snapshot(threadId, original.item.id)?.text === previous.text
    ) {
      const admission = forward(event)
      if (admission.accepted) {
        this.forget(previous)
        this.items.confirmReplay(original, id)
      }
      return admission
    }
    this.forget(previous)
    this.release.push(...previous.frames)
    return undefined
  }

  private forget(replay: Replay): void {
    this.pending.delete(replay.original.threadId)
    this.retainedBytes -= replay.bytes
  }

  private retain(threadId: string, replay: Replay): boolean {
    // The coalescer may evict a snapshot before its thread ends.
    if (
      this.pending.size >= MAX_CODEX_ACTIVE_ITEMS ||
      this.retainedBytes + replay.bytes > MAX_CODEX_ITEM_STREAM_RETAINED_BYTES
    ) {
      return false
    }
    this.retainedBytes += replay.bytes
    this.pending.set(threadId, replay)
    return true
  }
}
