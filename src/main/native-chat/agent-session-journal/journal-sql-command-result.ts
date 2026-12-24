import { verifyThreadAdmission } from '../../runtime/agent-session/launch/thread-directory-generation'
import { JournalSqlScope } from './journal-sql-scope'
import { journalDomainInputRecord } from './journal-domain-input-eligibility'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { nativeChatTaskListTool } from '../../../shared/native-chat/input/task-lists/native-chat-task-list'
import { readAntigravityPlanFrame } from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { latestJournalToolTurn } from './journal-domain-latest-task-list'
import { journalDomainPublicCursor } from './journal-domain-context-replacement'
import { claimJournalSqlItemInputs } from './journal-sql-item-claims'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemForWire } from '../agent-session-wire/publication/history/agent-session-item-wire-form'
import { journalPreviewSkeleton } from './journal-preview-item-projection'
import type Database from '../../sqlite/sync-database'
import type { JournalWriterCommand } from './journal-writer-command'
import {
  journalPlanWrite,
  type JournalWriterCommit,
  type JournalWriterPublication
} from './journal-writer-changes'
import { applyJournalWriterEffect, type JournalWriterCoordinate } from './journal-writer-effects'
import {
  readJournalDomainQueueRevision,
  readJournalDomainWaitingCardCount
} from './journal-domain-queue-revision'

export function finishJournalSqlCommand(
  db: Database.Database,
  stateDirectory: string,
  command: JournalWriterCommand,
  result: JournalWriterPublication & {
    cursor: JournalWriterCommit['cursor']
    publicCursor?: AgentJournalCursor
    inputChanged: boolean
  },
  value: unknown,
  coordinates: readonly JournalWriterCoordinate[],
  invalidatedItemIds: string[] = []
): JournalWriterCommit {
  const physicalEpoch = coordinates.at(-1)?.epoch ?? command.target.epoch
  const cursor =
    result.publicCursor ??
    (result.cursor.epoch !== physicalEpoch
      ? result.cursor
      : journalDomainPublicCursor(
          db,
          { sessionId: command.target.sessionId, epoch: physicalEpoch },
          result.cursor.sequence
        ))
  const publicCoordinates = coordinates.map((position) => ({ ...position, epoch: cursor.epoch }))
  const claims =
    coordinates.length > 0
      ? claimJournalSqlItemInputs(db, stateDirectory, command, result)
      : { referencedUploads: result.referencedUploads ?? [] }
  const receiptWritten =
    coordinates.length > 0 ||
    command.effects?.some(
      (effect) => effect.kind === 'store' && effect.mutation.input.kind === 'rewind-complete'
    )
  const effects = receiptWritten
    ? (command.effects ?? []).map((effect) =>
        applyJournalWriterEffect(db, stateDirectory, effect, publicCoordinates)
      )
    : []
  // Main-thread commit consumers only inspect metadata/placements; shorten oversized bodies before postMessage.
  // A history catch-up publishes a whole import at once, so its messages go as skeletons.
  const historyCatchUp = isHistoryCatchUp(command)
  let planWrite: JournalWriterCommit['planWrite']
  const boundedItems = result.items.map((item) => {
    const write = item.body.kind === 'tool-call' && nativeChatTaskListTool(item.body.name)
    const removal =
      !planWrite &&
      item.body.kind === 'status' &&
      item.turnScope?.kind === 'turn' &&
      readAntigravityPlanFrame(item.body.providerFrame)?.kind === 'removed' &&
      latestJournalToolTurn(db, command.target.sessionId, physicalEpoch) ===
        item.turnScope.turnItemId
    if ((write || removal) && isRootAgentJournalItem(item)) {
      planWrite = journalPlanWrite(item, cursor.epoch)
    }
    return historyCatchUp && item.body.kind === 'message'
      ? journalPreviewSkeleton(item)
      : agentJournalItemForWire(item).item
  })
  const publication: JournalWriterPublication = {
    ...(result.resetPrompts || command.operation.kind === 'epoch-replace'
      ? { resetPrompts: true as const }
      : {}),
    ...(result.promptDispatches !== undefined ? { promptDispatches: result.promptDispatches } : {}),
    items: boundedItems,
    ...(result.insertedItemIds !== undefined ? { insertedItemIds: result.insertedItemIds } : {}),
    cards: result.cards,
    ...(result.insertedCardIds !== undefined ? { insertedCardIds: result.insertedCardIds } : {}),
    receipts: result.receipts.map((receipt) => ({
      ...receipt,
      cursor: { ...receipt.cursor, epoch: cursor.epoch }
    })),
    ...(result.removedItemIds !== undefined ? { removedItemIds: result.removedItemIds } : {}),
    invalidatedItemIds,
    ...(result.placements !== undefined ? { placements: result.placements } : {}),
    ...(result.acceptedInputs !== undefined ? { acceptedInputs: result.acceptedInputs } : {}),
    ...(result.editDeadline !== undefined ? { editDeadline: result.editDeadline } : {}),
    referencedUploads: claims.referencedUploads
  }
  const queue = readJournalDomainQueueRevision(db, command.target.sessionId)
  const queueWaitingCount = commandMayChangeWaitingCards(
    command.operation.kind,
    result.cards.length
  )
    ? readJournalDomainWaitingCardCount(db, command.target.sessionId, queue.epoch)
    : undefined
  if ('threadAdmission' in command.operation && command.operation.threadAdmission) {
    verifyThreadAdmission(
      command.operation.threadAdmission,
      journalDomainInputRecord(new JournalSqlScope(db, command.target.sessionId, physicalEpoch))
    )
  }
  return {
    cursor,
    ...(planWrite ? { planWrite } : {}),
    inputChanged:
      result.inputChanged ||
      coordinates.some(
        (position) => position.epoch === queue.epoch && position.seq === queue.revision
      ),
    queueRevision: `${queue.epoch}:${queue.revision}`,
    ...(queueWaitingCount !== undefined ? { queueWaitingCount } : {}),
    keys: [],
    inputKeys: [],
    items: [
      ...result.items.map((item) => ({
        itemId: item.itemId,
        deleted: false as const,
        revision: item.revision,
        sequence: item.sequence,
        sequenceIndex: item.sequenceIndex ?? 0
      })),
      ...(result.removedItemIds ?? []).map((itemId) => ({
        itemId,
        deleted: true as const,
        revision: 0
      }))
    ],
    publication,
    value: publicJournalSqlValue(command, value, cursor, boundedItems),
    ...('goals' in claims ? { goals: claims.goals } : {}),
    effects,
    ...(receiptWritten && command.effects ? { receiptWritten: true as const } : {})
  }
}

function isHistoryCatchUp(command: JournalWriterCommand): boolean {
  return (
    command.operation.kind === 'steps' &&
    command.operation.steps.some(
      (step) => step.kind === 'settlement' && step.resolution.kind === 'history-catch-up'
    )
  )
}

function publicJournalSqlValue(
  command: JournalWriterCommand,
  value: unknown,
  cursor: AgentJournalCursor,
  boundedItems: AgentJournalRenderItem[]
): unknown {
  const operation = command.operation.kind
  if (operation === 'lifecycle' && command.operation.takenStop) {
    return value
  }
  if (operation === 'steps' && value && typeof value === 'object') {
    return 'items' in value ? { ...value, cursor, items: boundedItems } : { ...value, cursor }
  }
  if (
    operation === 'item' ||
    operation === 'item-claiming' ||
    operation === 'prompt-mutate' ||
    operation === 'shutdown-cut'
  ) {
    return value && typeof value === 'object' ? { ...value, cursor } : value
  }
  if (
    operation === 'submission' ||
    operation === 'dispatch' ||
    operation === 'lifecycle' ||
    operation === 'tombstone' ||
    operation === 'goal-withdraw' ||
    operation === 'context-clear' ||
    operation === 'context-rewind' ||
    operation === 'rewind-cut' ||
    operation === 'epoch-replace' ||
    operation === 'stop' ||
    operation === 'queue-resume' ||
    operation === 'queue-reopen'
  ) {
    return value == null ? value : cursor
  }
  if (operation === 'stop-accept' && value && typeof value === 'object') {
    return { ...value, mark: cursor }
  }
  return value
}

export function journalSqlInputCoordinates(
  epoch: string,
  positions: readonly {
    kind: 'submission' | 'dispatch' | 'queue-reopen'
    cursor: AgentJournalCursor
  }[]
): JournalWriterCoordinate[] {
  return positions.map((position) => ({
    kind: position.kind === 'queue-reopen' ? 'tombstone' : position.kind,
    epoch,
    seq: position.cursor.sequence
  }))
}

function commandMayChangeWaitingCards(
  kind: JournalWriterCommand['operation']['kind'],
  cardChanges: number
): boolean {
  if (cardChanges > 0) {
    return true
  }
  switch (kind) {
    case 'open':
    case 'fork-install':
    case 'epoch-replace':
    case 'context-clear':
    case 'queue-insert':
    case 'queue-update':
    case 'queue-hold':
    case 'queue-return':
    case 'queue-withdraw':
    case 'queue-move':
    case 'queue-steer':
    case 'automatic-submission':
    case 'queue-batch':
    case 'send-admission':
    case 'submission':
    case 'dispatch':
    case 'handover':
    case 'accept-late':
    case 'late-dispatch':
    case 'pending-unknown':
    case 'pending-reject':
    case 'queued-reject':
    case 'hold-unsent':
    case 'stop-accept':
      return true
    case 'command-open':
    case 'command-settle':
    case 'context-rewind':
    case 'dead-generation-settle':
    case 'edit-lease':
    case 'goal-withdraw':
    case 'item':
    case 'item-claiming':
    case 'lifecycle':
    case 'prompt-mutate':
    case 'queue-reopen':
    case 'queue-reopen-mark':
    case 'queue-resume':
    case 'rewind-cut':
    case 'shutdown-cut':
    case 'stale-settle':
    case 'start-failure-settle':
    case 'steps':
    case 'stop':
    case 'tombstone':
    case 'unheld-turns-settle':
      return false
  }
}
