import { expect, it } from 'vitest'
import { groupThreads } from '../../resources/plugins/launch/quibo.quibo-factory/src/thread-grouping.ts'

const message = (id, sender, recipient, ticket, at) => ({ id, sender, recipient, ticket, at })

it('keeps a ticket in one thread and a ticketless pair in one, whoever wrote', () => {
  const threads = groupThreads([
    message(4, 'worker-1', 'architect', null, 40),
    message(3, 'tester-1', 'worker-1', 'ET-1', 30),
    message(2, 'architect', 'worker-1', null, 20),
    message(1, 'architect', 'human', 'ET-1', 10)
  ])
  expect(threads.map(({ title, messages }) => [title, messages.map(({ id }) => id)])).toEqual([
    ['architect ↔ worker-1', [2, 4]],
    ['ET-1', [1, 3]]
  ])
})
