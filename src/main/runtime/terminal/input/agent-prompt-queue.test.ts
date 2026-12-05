import { expect, it } from 'vitest'
import { serializeAgentPromptQueue } from './agent-prompt-queue'

it('keeps later writes behind an active write when a queued caller cancels', async () => {
  const tails = new Map<string, Promise<void>>()
  const events: string[] = []
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const first = serializeAgentPromptQueue(tails, 'pty', 1, async () => {
    events.push('first')
    await gate
  })
  const controller = new AbortController()
  const cancelled = serializeAgentPromptQueue(
    tails,
    'pty',
    1,
    async () => {
      events.push('cancelled')
    },
    { signal: controller.signal }
  )
  controller.abort()
  await expect(cancelled).rejects.toThrow('terminal_prompt_queued_cancelled')
  const third = serializeAgentPromptQueue(tails, 'pty', 1, async () => {
    events.push('third')
  })
  await new Promise((resolve) => setImmediate(resolve))
  expect(events).toEqual(['first'])
  release()
  await Promise.all([first, third])
  expect(events).toEqual(['first', 'third'])
})
