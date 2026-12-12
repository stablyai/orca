import { expect, it } from 'vitest'
import { createHoverPreviewCache } from './native-chat-hover-preview-cache'

it('publishes recovered and refreshed previews only to observers of the same key', async () => {
  const cache = createHoverPreviewCache<string>({ freshMs: 60_000, maxEntries: 4 })
  const seen: (string | null)[] = []
  const unsubscribe = cache.subscribe('pr', () => seen.push(cache.read('pr')))

  await expect(
    cache.load('pr', async () => {
      throw new Error('unreachable')
    })
  ).rejects.toThrow('unreachable')
  await cache.load('other-pr', async () => 'closed')
  expect(seen).toEqual([])

  await cache.load('pr', async () => 'open')
  cache.expire('pr')
  await cache.load('pr', async () => null)
  expect(cache.read('pr')).toBe('open')
  await cache.load('pr', async () => 'merged')
  expect(seen).toEqual(['open', 'merged'])

  unsubscribe()
  cache.expire('pr')
  await cache.load('pr', async () => 'merged')
  expect(seen).toEqual(['open', 'merged'])
})

it('keeps a later subscriber when an earlier unsubscribe runs twice', async () => {
  const cache = createHoverPreviewCache<string>({ freshMs: 60_000, maxEntries: 4 })
  const first = cache.subscribe('pr', () => {})
  first()
  const seen: string[] = []
  cache.subscribe('pr', () => seen.push('later'))
  first()
  await cache.load('pr', async () => 'merged')
  expect(seen).toEqual(['later'])
})

it('clear drops settled and in-flight answers, tells observers, and makes the next load ask again', async () => {
  const cache = createHoverPreviewCache<string>({ freshMs: 60_000, maxEntries: 10 })
  let calls = 0
  const fetch = async (): Promise<string> => `answer ${++calls}`
  const seen: (string | null)[] = []
  cache.subscribe('a', () => seen.push(cache.read('a')))
  await cache.load('a', fetch)
  const inFlight = cache.load('b', fetch)
  expect(cache.read('a')).toBe('answer 1')

  cache.clear()
  await inFlight

  expect(seen).toEqual(['answer 1', null])
  expect(cache.read('a')).toBeNull()
  expect(cache.read('b')).toBeNull()
  expect(await cache.load('a', fetch)).toBe('answer 3')
})
