import { expect, it } from 'vitest'
import { startWithinLimit, watchBackgroundRun } from './automations/bot-background-run'
import { backgroundRunPower } from './automations/bot-background-run-power'
import type { BotRunSend, BotTurnEnd } from './runs/bot-run-turn-watch'

it('stops a background start that delivers after its owner has disposed the run', async () => {
  const watch = watchBackgroundRun(
    backgroundRunPower({
      clock: { now: () => 0, settled: () => true },
      readFullWake: async () => true,
      generation: () => 0,
      suspends: () => 0,
      holdAwake: () => () => {}
    }),
    'late-summary'
  )
  const entering = Promise.withResolvers<void>()
  const delivery = Promise.withResolvers<BotRunSend>()
  const stopped = Promise.withResolvers<void>()
  const end = Promise.withResolvers<BotTurnEnd>()
  let active = false
  const start = startWithinLimit(
    watch,
    {
      setup: async () => ({
        next: () => end.promise,
        dispose: () => end.reject(new Error('disposed'))
      }),
      start: async () => {
        entering.resolve()
        const sent = await delivery.promise
        active = true
        return sent
      },
      stopTurn: async () => {
        active = false
        stopped.resolve()
        return { outcome: 'accepted' }
      }
    },
    300_000
  )
  const settled = start.ended.catch(() => undefined)
  try {
    await entering.promise
    start.dispose()
    delivery.resolve({ sessionId: 'late-summary', clientMessageId: 'prompt', fingerprint: 'body' })
    await stopped.promise
    await settled
    expect(active).toBe(false)
  } finally {
    start.dispose()
    watch.end()
  }
})
