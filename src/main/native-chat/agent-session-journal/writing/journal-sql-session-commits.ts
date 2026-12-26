import type { JournalSqlRequest, JournalSqlResponse } from '../sql-writer/journal-sql-protocol'
import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalWriterCommit } from './journal-writer-changes'
import type { JournalSqlMaintenance, JournalSqlMaintenanceResult } from '../journal-sql-maintenance'
import * as ownerWorker from '../sql-writer/journal-sql-owner-worker'

type SessionCommit = { sessionId: string; ownerToken?: string }

export class JournalSqlSessionCommits {
  private readonly commitListeners = new Set<(change: SessionCommit) => void>()

  constructor(
    private readonly request: (command: JournalSqlRequest['command']) => Promise<JournalSqlResponse>
  ) {}

  subscribe = (listener: (change: SessionCommit) => void): (() => void) => {
    this.commitListeners.add(listener)
    return () => this.commitListeners.delete(listener)
  }

  async write(command: JournalWriterCommand): Promise<JournalWriterCommit> {
    const { sessionId, ownerToken } = command.target
    const commit = await this.sessionMutation(sessionId, async () =>
      ownerWorker.extractCommitResponse(await this.request({ type: 'write', command }))
    )
    if (
      commit.items.length ||
      commit.publication?.resetPrompts ||
      commit.forkInstalled ||
      (command.operation.kind === 'epoch-replace' && commit.cursor.epoch !== command.target.epoch)
    ) {
      this.commitListeners.forEach((listener) => listener({ sessionId, ownerToken }))
    }
    return commit
  }

  async maintain(operation: JournalSqlMaintenance): Promise<JournalSqlMaintenanceResult> {
    const run = async () =>
      ownerWorker.extractMaintenanceResponse(await this.request({ type: 'maintenance', operation }))
    if (operation.kind !== 'import-finish') {
      return run()
    }
    const sessionId = operation.header.sessionId
    const result = await this.sessionMutation(sessionId, run)
    this.commitListeners.forEach((listener) => listener({ sessionId }))
    return result
  }

  private async sessionMutation<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof ownerWorker.JournalIndeterminateWriteError) {
        this.commitListeners.forEach((listener) => listener({ sessionId }))
      }
      throw error
    }
  }
}
