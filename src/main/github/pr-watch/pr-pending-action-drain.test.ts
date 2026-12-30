import { expect, it } from 'vitest'
import { PRPendingActionDrain } from './pr-pending-action-drain'

it('runs a row that became due while the next backoff was being read', async () => {
  const due = ['first']
  const started: string[] = []
  let answerNextAt: (next: number | null) => void = () => {}
  const drain = new PRPendingActionDrain<string>({
    readDue: async (_limit, running) => due.filter((key) => !running.includes(key)),
    keyOf: (key) => key,
    start: (key) => started.push(key),
    // The next-attempt read only sees rows due later, never ones already due.
    nextAt: () => new Promise((resolve) => (answerNextAt = resolve)),
    now: () => 0
  })

  drain.run()
  await new Promise((resolve) => setImmediate(resolve))
  expect(started).toEqual(['first'])

  due.push('captured')
  drain.run()
  answerNextAt(null)
  await new Promise((resolve) => setImmediate(resolve))
  expect(started).toEqual(['first', 'captured'])
  drain.stop()
})
