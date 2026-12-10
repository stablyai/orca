import { describe, expect, it } from 'vitest'
import type { JournalSqlRequest } from './journal-sql-protocol'
import { JournalSqlWriterQueue } from './journal-sql-writer-queue'

function write(id: number, sessionId: string): JournalSqlRequest {
  return {
    id,
    batch: { sessionId, steps: 1, bytes: 1 },
    command: {
      type: 'write',
      command: {
        target: { sessionId, epoch: 'epoch', ownerToken: 'owner' },
        operation: { kind: 'steps', steps: [] }
      }
    }
  }
}

function drainIds(queue: JournalSqlWriterQueue): number[][] {
  const order: number[][] = []
  while (queue.size > 0) {
    order.push(queue.take().map((request) => request.id))
  }
  return order
}

describe('JournalSqlWriterQueue', () => {
  it('promotes a chat retried after a rollback ahead of its later write', () => {
    const queue = new JournalSqlWriterQueue()
    queue.push(write(1, 'a'))
    queue.push(write(2, 'b'))
    const rolledBack = queue.take()
    queue.push(write(3, 'a'))

    queue.retryAlone(rolledBack)
    queue.promote('a')

    expect(drainIds(queue)).toEqual([[1], [3], [2]])
  })
})
