import { codexRelayContinuedItemId } from '../../app-server/codex-relay-item-continuation'
import { codexStructuredItemKey } from '../items/codex-structured-item-stream-bounds'
import { readCodexItemStreamRecord } from '../items/codex-structured-item-stream-events'
import { codexTurnItemKey, type CodexThreadItem } from '../items/codex-thread-item-identity'
import type { CodexStructuredSessionEvent } from '../session-lifecycle/codex-structured-session-state'
import type { CodexOpenTextItemsStore, OpenCodexTextItem } from './codex-open-text-items'
import type { CodexJournalTranslationAdmission } from './codex-structured-journal-contracts'

type Notification = Extract<CodexStructuredSessionEvent, { type: 'notification' }>

export type CodexStreamCompletion = {
  event: Notification
  settle?: (admission: CodexJournalTranslationAdmission) => void
}

/** Codex skips a second start when the done item completes the active response under a new id. */
export function codexStreamCompletion(
  store: CodexOpenTextItemsStore,
  event: Notification,
  turnId: string,
  item: CodexThreadItem,
  turn: ReadonlyMap<string, OpenCodexTextItem>
): CodexStreamCompletion | undefined {
  if (turn.has(item.id) || codexRelayContinuedItemId(item.id)) {
    return
  }
  const { threadId } = event
  const liveKey = codexStructuredItemKey(threadId, item.id)
  const known = store.identities.get(liveKey)
  if (
    store.ordinals.assignedOrdinal(threadId, turnId, item.id) !== undefined ||
    store.identities.has(codexTurnItemKey(threadId, turnId, item.id)) ||
    (known?.provider === 'codex' && known.turnId === turnId)
  ) {
    // Repeating a previous completion must not discard a newer draft.
    return { event }
  }
  if (store.activeItems.has(liveKey) || known?.provider === 'orca') {
    return
  }

  let source: OpenCodexTextItem | undefined
  for (const entry of turn.values()) {
    if (entry.type !== 'agentMessage') {
      continue
    }
    if (source || entry.abandoned) {
      return
    }
    source = entry
  }
  if (source?.identity.provider !== 'codex') {
    return
  }
  const key = codexStructuredItemKey(threadId, source.itemId)
  const active = store.activeItems.get(key)
  if (
    active?.startedAt === undefined ||
    active.turnId !== turnId ||
    store.ordinals.assignedOrdinal(threadId, turnId, source.itemId) !== source.identity.ordinal
  ) {
    return
  }

  // Route through the ordinary completion path, retaining the stream's start time and row.
  const params = {
    ...readCodexItemStreamRecord(event.params),
    item: { ...item, id: source.itemId }
  }
  return {
    event: { ...event, params },
    settle: (admission) => {
      if (admission.accepted) {
        store.ordinals.release(threadId, turnId, active.item.id, item.id)
        store.identities.delete(key)
        store.identities.set(liveKey, active.identity)
      }
    }
  }
}
