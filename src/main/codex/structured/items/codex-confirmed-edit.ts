import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexThreadId, readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { splitMoveMarker } from '../../../../shared/native-chat/tools/native-chat-edit-patch-files'
import type {
  CodexActiveJournalItem,
  CodexJournalItemNotification,
  CodexJournalTranslatorDeps
} from '../journal/codex-structured-journal-contracts'
import { codexItemRunState } from './codex-item-run-state'
import type { CodexThreadItem } from './codex-thread-item-identity'
import {
  recordLiveConfirmedEdit,
  reserveEditOrder
} from '../../../native-chat/agent-session-wire/journal-ingress/live-confirmed-edits'
import type { StructuredAgentSessionItemCommitted } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

// Acquisition and journal retries retain the original params object. Never stamp provider data.
const completionOrders = new WeakMap<object, number>()

export function stampCodexEditOrder(params: unknown): void {
  const frame = readRecord(params)
  if (readRecord(frame.item).type === 'fileChange' && !completionOrders.has(frame)) {
    completionOrders.set(frame, reserveEditOrder())
  }
}

export function codexConfirmedEditCommit(
  event: CodexJournalItemNotification,
  item: CodexThreadItem,
  active: CodexActiveJournalItem | undefined,
  deps: Pick<CodexJournalTranslatorDeps, 'localClock' | 'primaryThreadId' | 'sessionId'>
): StructuredAgentSessionItemCommitted | undefined {
  const primaryThreadId = deps.primaryThreadId?.()
  const { sessionId } = deps
  const completedAt = event.observedAt
  const order = completionOrders.get(readRecord(event.params))
  if (
    !sessionId ||
    completedAt === undefined ||
    order === undefined ||
    !deps.localClock ||
    event.method !== 'item/completed' ||
    event.dispatchSequenceAtReceipt === undefined ||
    event.dispatchSequenceAtReceipt < 0 ||
    !primaryThreadId ||
    readCodexThreadId(event.params) !== primaryThreadId ||
    event.threadId !== primaryThreadId ||
    !active?.turnId ||
    active.item.type !== 'fileChange' ||
    readCodexTurnId(event.params) !== active.turnId ||
    item.type !== 'fileChange' ||
    codexItemRunState(item) !== 'completed' ||
    !Array.isArray(item.changes) ||
    item.changes.length !== 1
  ) {
    return undefined
  }
  const change = readRecord(item.changes[0])
  const kind = readRecord(change.kind)
  return kind.type === 'update' &&
    kind.move_path == null &&
    typeof change.diff === 'string' &&
    !splitMoveMarker(change.diff).movedTo
    ? (row, epoch) => recordLiveConfirmedEdit(sessionId, epoch, row, { completedAt, order })
    : undefined
}
