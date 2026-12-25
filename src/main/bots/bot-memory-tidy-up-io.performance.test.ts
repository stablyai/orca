import { afterEach, expect, it, vi } from 'vitest'
import { withLimit } from './automations/bot-background-run'
import { createBotMemoryHistory } from './bot-memory-history'
import { BotSalvageStore } from './bot-memory-salvage-store'
import { TidyUpHistoryReads } from './bot-memory-tidy-up-reply'

afterEach(() => {
  vi.useRealTimers()
})

it.each([100, 1_000])(
  'bounds salvage admission across %i attempts behind a stalled write',
  async (count) => {
    vi.useFakeTimers()
    const disk = Promise.withResolvers<void>()
    let writes = 0
    const store = new BotSalvageStore({
      read: async () => null,
      write: async () => {
        writes++
        if (writes === 1) {
          await disk.promise
        }
      }
    })
    const month = '2026-11'
    const first = store.recordMoved('first', month, ['first line'], 1)
    const second = store.recordMoved('second', month, ['second line'], 2)
    const admitted = Promise.all([withLimit(first, 10_000), withLimit(second, 10_000)])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await admitted).toEqual(['timed_out', 'timed_out'])

    const attempts = Array.from({ length: count }, (_, index) =>
      withLimit(
        store.recordMoved(`bot-${index}`, month, [`line ${index}`], index + 3),
        10_000
      ).catch(() => 'refused')
    )
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await Promise.all(attempts)).toEqual(Array(count).fill('refused'))
    expect(writes).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    disk.resolve()
    await Promise.all([first, second])
    await store.recordMoved('recovered', month, ['later line'], count + 3)
    expect(writes).toBe(3)
    const lines = async (botId: string) =>
      Object.values((await store.get(botId)).sources).map(({ line }) => line)
    expect(await lines('first')).toEqual(['first line'])
    expect(await lines('second')).toEqual(['second line'])
    expect(await lines('recovered')).toEqual(['later line'])
  }
)

it.each([100, 1_000])('keeps constant history reactions across %i skipped waits', async (count) => {
  vi.useFakeTimers()
  const disk = Promise.withResolvers<void>()
  let persisted: string | null = null
  const history = createBotMemoryHistory({
    read: async () => persisted,
    write: async (_botId, text) => {
      await disk.promise
      persisted = text
    },
    bots: async () => []
  })
  const botId = 'bot'
  const writing = history.append(
    botId,
    { kind: 'tidy-up' },
    {
      added: [{ line: '- a durable fact', after: null }],
      removed: []
    }
  )
  const pending = history.list(botId)
  const reactions = vi.spyOn(pending, 'then')
  const reads = new TidyUpHistoryReads(history.list)
  const first = reads.read(botId)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await first).toEqual([])
  expect(reactions).toHaveBeenCalledTimes(1)

  const repeated = Promise.all(Array.from({ length: count }, () => reads.read(botId)))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await repeated).toEqual(Array.from({ length: count }, () => []))
  expect(reactions).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)

  disk.resolve()
  await writing
  await pending
  await vi.advanceTimersByTimeAsync(0)
  expect(await reads.read(botId)).toMatchObject([
    { change: { added: [{ line: '- a durable fact' }] } }
  ])
  expect(vi.getTimerCount()).toBe(0)
})
