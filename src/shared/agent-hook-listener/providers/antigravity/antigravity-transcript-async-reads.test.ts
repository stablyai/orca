import { expect, it } from 'vitest'
import { createSerializedAntigravityReader } from './antigravity-transcript-async-reads'

it('gives a later hook its own read instead of one begun before it arrived', async () => {
  const read = createSerializedAntigravityReader<string | undefined>()
  let content = 'first prompt'
  let finishFirst!: () => void
  const firstOpen = new Promise<void>((resolve) => {
    finishFirst = resolve
  })
  let firstWanted = true
  const started: string[] = []

  const first = read(
    'prompt:/t.jsonl',
    'pane',
    () => firstWanted,
    async () => {
      const seen = content
      started.push('first')
      await firstOpen
      return seen
    },
    undefined
  )
  const second = read(
    'prompt:/t.jsonl',
    'pane',
    () => true,
    async (keepReading) => {
      started.push('second')
      return keepReading() ? content : undefined
    },
    undefined
  )
  // The first hook timed out and the transcript grew while its read was still open.
  firstWanted = false
  content = 'second prompt'
  await Promise.resolve()
  expect(started).toEqual(['first'])
  finishFirst()

  expect(await first).toBe('first prompt')
  expect(await second).toBe('second prompt')
})
