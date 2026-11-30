import { expect, it } from 'vitest'
import type { WatchReply } from './watch-contract'
import { createWatchCommandDedupe, WATCH_COMMAND_DEDUPE_MAX } from './watch-command-dedupe'

it('keeps live reply IDs while limiting new work at capacity', async () => {
  const dedupe = createWatchCommandDedupe(() => 10_000)
  const pending = dedupe.run('pending', () => new Promise<WatchReply>(() => {}))
  const complete = async (id: string): Promise<WatchReply> => ({ v: 1, id, ok: true })
  const firstReply = await dedupe.run('first', () => complete('first'))
  for (let index = 2; index < WATCH_COMMAND_DEDUPE_MAX; index += 1) {
    await dedupe.run(`settled-${index}`, () => complete(`settled-${index}`))
  }
  const unexpectedExecution = async (): Promise<never> => {
    throw new Error('An existing or refused command must not execute again')
  }
  expect(dedupe.run('pending', unexpectedExecution)).toBe(pending)
  expect(await dedupe.run('first', unexpectedExecution)).toEqual(firstReply)
  expect(await dedupe.run('overflow', unexpectedExecution)).toEqual({
    v: 1,
    id: 'overflow',
    ok: false,
    reason: 'unavailable'
  })
})
