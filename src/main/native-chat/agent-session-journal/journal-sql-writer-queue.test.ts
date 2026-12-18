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

  it('returns queued writes and leaves close to shut the writer down', () => {
    const queue = new JournalSqlWriterQueue()
    queue.push({ ...write(1, 'a'), urgent: true })
    queue.push(write(2, 'b'))
    queue.push({ id: 3, command: { type: 'close' } })
    queue.push(write(4, 'c'))

    expect(queue.takeAllExceptClose().map((request) => request.id)).toEqual([1, 2, 4])
    expect(queue.size).toBe(1)
    expect(queue.peek()?.command.type).toBe('close')
  })
})
