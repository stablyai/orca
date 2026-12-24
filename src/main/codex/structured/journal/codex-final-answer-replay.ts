import { codexRelayContinuedItemId } from '../../app-server/codex-relay-item-continuation'
import { codexStructuredItemKey } from '../items/codex-structured-item-stream-bounds'
import { readCodexItemStreamRecord } from '../items/codex-structured-item-stream-events'
import { codexMessageBlocks } from '../items/codex-structured-item-translation'
import { codexTurnItemKey, type CodexThreadItem } from '../items/codex-thread-item-identity'
import type { CodexStructuredSessionEvent } from '../session-lifecycle/codex-structured-session-state'
import type { CodexOpenTextItemsStore } from './codex-open-text-items'
import type {
  CodexJournalTranslationAdmission,
  OpenCodexTextItem
} from './codex-structured-journal-contracts'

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
  const target = store.ordinals.position(threadId, turnId, item.id)
  if (
    (target && target.source !== 'seeded') ||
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
  const { identity, itemId } = source
  const position = store.ordinals.position(threadId, turnId, itemId)
  if (target) {
    // A replay may recreate a provisional draft missing from the snapshot. Only retire that draft.
    return position?.source === 'live' ? undefined : { event }
  }
  const key = codexStructuredItemKey(threadId, itemId)
  const active = store.activeItems.get(key)
  // A replay starting at a delta has no start time; only a reserved draft can identify it.
  if (
    position?.ordinal !== identity.ordinal ||
    (active
      ? active.startedAt === undefined || active.turnId !== turnId
      : position.source !== 'resumed') ||
    codexMessageBlocks(item).length === 0
  ) {
    return
  }

  // Route through the ordinary completion path, retaining the stream's start time and row.
  const params = {
    ...readCodexItemStreamRecord(event.params),
    item: { ...item, id: itemId }
  }
  return {
    event: { ...event, params },
    settle: (admission) => {
      if (admission.accepted) {
        store.ordinals.release(threadId, turnId, itemId, item.id)
        store.identities.delete(key)
        store.identities.set(liveKey, identity)
      }
    }
  }
}
