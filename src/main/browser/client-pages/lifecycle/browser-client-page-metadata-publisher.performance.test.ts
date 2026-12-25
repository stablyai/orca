import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hostUnshownPage } from './browser-client-page-metadata-publisher.test-fixture'

let page: Awaited<ReturnType<typeof hostUnshownPage>>

beforeEach(async () => {
  vi.useFakeTimers()
  page = await hostUnshownPage(() => vi.advanceTimersByTimeAsync(5_000))
})
afterEach(async () => {
  await page.close()
  vi.useRealTimers()
})

// #80879 made pages nobody looks at publish; each send costs the server a workspace save and re-list.
it('sends an unwatched page that keeps rewriting itself once every ten seconds', async () => {
  page.guestShows({ url: 'https://example.com/' })
  await vi.advanceTimersByTimeAsync(60_000)
  page.sent.length = 0
  for (let second = 1; second <= 600; second += 1) {
    const loading = second % 2 === 1
    page.guestShows({ url: `https://example.com/#t=${second}`, title: `Tick ${second}`, loading })
    await vi.advanceTimersByTimeAsync(1_000)
  }
  // What is left of a burst of ten, then one every ten seconds.
  expect(page.sent).toHaveLength(70)
  expect(page.passive.every(Boolean)).toBe(true)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(page.sent.at(-1)).toMatchObject({ title: 'Tick 600', loading: false })
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  [6, 17],
  [60, 76]
])('gives each of %i commands one prompt update, not a new burst', async (commands, sends) => {
  page.guestShows({ url: 'https://example.com/' })
  await vi.advanceTimersByTimeAsync(60_000)
  page.sent.length = 0
  for (let second = 1; second <= commands; second += 1) {
    page.executor.pageMetadata.commandSettled('page-a')
    for (let tick = 0; tick < 10; tick += 1) {
      page.guestShows({ title: `Tick ${second}.${tick}` })
      await vi.advanceTimersByTimeAsync(100)
    }
  }
  // One a command, beside what is left of a burst of ten and its one every ten seconds.
  expect(page.sent).toHaveLength(sends)
})
