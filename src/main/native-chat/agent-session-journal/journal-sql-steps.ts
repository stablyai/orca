import { checkpointJournalRequestEvents } from './journal-writer-request-events'
import type { JournalSqlMessage } from './journal-sql-message-commit'
import type Database from '../../sqlite/sync-database'
import type { JournalWriterCommand } from './journal-writer-command'
import { writeStep } from './journal-sql-write-step'
import { journalSqlFailure } from './journal-sql-failure'
import type { JournalStepsResult } from './writing/journal-writer-step'
import {
  journalDomainLifecycleCommit,
  type JournalDomainLifecycleCommit
} from './journal-domain-lifecycle'

export type JournalDomainStepsCommit = JournalDomainLifecycleCommit & { value: JournalStepsResult }

/** Each successful step survives a later failure; failed-step payloads and effects never escape. */
export function runJournalSqlSteps(
  db: Database.Database,
  command: JournalWriterCommand & { operation: { kind: 'steps' } },
  savedAt: number
): JournalDomainStepsCommit {
  if (command.effects) {
    throw new Error('journal step commands carry no host receipt')
  }
  const result: JournalDomainStepsCommit = {
    ...journalDomainLifecycleCommit(db, command.target),
    value: { outcomes: [] },
    invalidatedItemIds: []
  }
  const { steps, dropped } = command.operation
  if (dropped) {
    result.value.outcomes = steps.map(() => ({ kind: 'dropped' }))
    return result
  }
  const deleted = new Set<string>()
  for (const step of steps) {
    const restoreRequestEvents = checkpointJournalRequestEvents(db)
    db.exec('SAVEPOINT journal_step')
    try {
      const { commit, outcome } = writeStep(db, command, step, savedAt)
      db.exec('RELEASE journal_step')
      if (commit) {
        result.cursor = commit.cursor
        result.items.push(...commit.items)
        result.insertedItemIds ??= []
        result.insertedItemIds.push(...(commit.insertedItemIds ?? []))
        result.receipts.push(...commit.receipts)
        result.cards.push(...commit.cards)
        for (const item of commit.items) {
          deleted.delete(item.itemId)
        }
        for (const id of commit.removedItemIds) {
          deleted.add(id)
        }
        result.coordinates.push(...commit.coordinates)
        result.inputChanged ||= commit.inputChanged
        if (commit.promptDispatches?.length) {
          result.promptDispatches ??= []
          result.promptDispatches.push(...commit.promptDispatches)
        }
        result.invalidatedItemIds!.push(
          ...(commit.invalidatedItemIds ?? [
            ...commit.items.map((item) => item.itemId),
            ...commit.removedItemIds
          ])
        )
        result.acceptedInputs = commit.acceptedInputs ?? result.acceptedInputs
        if (commit.editDeadline !== undefined) {
          result.editDeadline = commit.editDeadline
        }
      }
      result.value.outcomes.push(outcome)
    } catch (error) {
      // SQLITE_FULL can roll back the whole transaction; without its savepoint the next line would hide why.
      if (!db.isTransaction) {
        throw error
      }
      db.exec('ROLLBACK TO journal_step; RELEASE journal_step')
      restoreRequestEvents()
      result.value.failure = journalSqlFailure(error)
      break
    }
  }
  result.removedItemIds = [...deleted]
  result.items = [...new Map(result.items.map((item) => [item.itemId, item])).values()].filter(
    (item) => !deleted.has(item.itemId)
  )
  result.value.cursor = result.cursor
  result.value.items = result.items
  return result
}

export function journalSqlTextSteps(
  steps: Extract<JournalWriterCommand['operation'], { kind: 'steps' }>['steps']
): JournalSqlMessage[] | null {
  if (steps.length === 0) {
    return null
  }
  const messages: JournalSqlMessage[] = []
  for (const step of steps) {
    if (step.kind !== 'resolved-item' || step.resolution.kind !== 'text-snapshot') {
      return null
    }
    messages.push({ ...step.resolution, options: step.options })
  }
  return messages
}
