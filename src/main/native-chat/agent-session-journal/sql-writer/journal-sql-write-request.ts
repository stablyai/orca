import type Database from '../../../sqlite/sync-database'
import type { JournalForkStages } from '../forks/journal-fork-stages'
import type { JournalSqlCommand } from '../writing/journal-sql-command'
import { applyJournalSqlMaintenance } from '../journal-sql-maintenance'
import type { JournalSqlRequest, JournalSqlResponse } from './journal-sql-protocol'
import { applyJournalWriterEffect } from '../journal-writer-effects'
import type { JournalLegacyCustody } from '../database/journal-legacy-custody'

export type JournalSqlWriteRequest = {
  id: number
  urgent?: true
  command: Exclude<
    JournalSqlRequest['command'],
    | { type: 'close' }
    | { type: 'promote' }
    | { type: 'stored-output-writes' }
    | { type: 'text-tail-writes' }
    | { type: 'start-deferred-indexes' }
  >
}
export type JournalSqlCommitResponse = Extract<
  JournalSqlResponse,
  { type: 'committed' | 'effects' | 'maintenance' }
>

export type JournalSqlWriteContext = {
  database: Database.Database
  executor: JournalSqlCommand
  forks: JournalForkStages
  stateDirectory: string
  legacyCustody: JournalLegacyCustody | undefined
  /** Whether the destination a durable retirement save names is still the open database. */
  destinationCurrent: (
    operation: Extract<
      Extract<JournalSqlWriteRequest['command'], { type: 'maintenance' }>['operation'],
      { kind: 'legacy-retirement-save' }
    >
  ) => boolean
}

/** A writer request's fork changes roll back with its savepoint. */
export async function applyJournalSqlWriteRequest(
  context: JournalSqlWriteContext,
  request: JournalSqlWriteRequest
): Promise<JournalSqlCommitResponse> {
  const { database, executor, forks, stateDirectory } = context
  const { command, id } = request
  const checkpoint = journalSqlLeavesForksAlone(request) ? undefined : forks.checkpoint()
  try {
    if (command.type === 'maintenance') {
      if (
        command.operation.kind === 'legacy-retirement-save' &&
        !context.destinationCurrent(command.operation)
      ) {
        throw new Error('journal destination generation changed')
      }
      return {
        type: 'maintenance',
        id,
        result:
          command.operation.kind === 'fork-source-hold' ||
          command.operation.kind === 'fork-source-release' ||
          command.operation.kind === 'fork-stage-begin' ||
          command.operation.kind === 'fork-stage-page' ||
          command.operation.kind === 'fork-abort'
            ? forks.apply(command.operation, Date.now())
            : applyJournalSqlMaintenance(database, command.operation)
      }
    }
    return command.type === 'write'
      ? { type: 'committed', id, commit: await executor.apply(command.command, Date.now()) }
      : {
          type: 'effects',
          id,
          results: command.effects.map((effect) =>
            applyJournalWriterEffect(database, stateDirectory, effect, [], context.legacyCustody)
          )
        }
  } catch (error) {
    if (checkpoint) {
      forks.rollback(checkpoint)
    }
    throw error
  }
}

/** Sweep reads never touch fork stages, so take no fork snapshot. */
export function journalSqlLeavesForksAlone(request: Pick<JournalSqlRequest, 'command'>): boolean {
  const { command } = request
  return (
    command.type === 'effects' &&
    command.effects.length > 0 &&
    command.effects.every(
      (effect) =>
        effect.kind === 'sweep' &&
        (effect.operation.kind === 'legacy-custody-gate' ||
          effect.operation.kind === 'legacy-custody-end' ||
          effect.operation.kind === 'resume' ||
          (effect.operation.kind === 'candidate' && !effect.operation.mark))
    )
  )
}

/** A durable retirement save or a fork install raises the whole transaction's sync level. */
export function journalSqlWriteDurability(
  requests: readonly JournalSqlWriteRequest[]
): 'normal' | 'full' | 'retirement' {
  if (
    requests.some(
      (request) =>
        (request.command.type === 'write' && request.command.command.forkInstall?.move) ||
        (request.command.type === 'effects' &&
          request.command.effects.length === 1 &&
          request.command.effects[0].kind === 'store' &&
          request.command.effects[0].mutation.input.kind === 'command' &&
          request.command.effects[0].mutation.input.command.kind === 'chat-move' &&
          request.command.effects[0].mutation.input.command.move.action !== 'decision') ||
        (request.command.type === 'maintenance' &&
          request.command.operation.kind === 'legacy-retirement-save' &&
          request.command.operation.durable)
    )
  ) {
    return 'retirement'
  }
  return requests.some(
    (request) => request.command.type === 'write' && request.command.command.forkInstall
  )
    ? 'full'
    : 'normal'
}
