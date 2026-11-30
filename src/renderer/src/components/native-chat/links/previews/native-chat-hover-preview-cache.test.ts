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
  const open = cache.readSnapshot('pr')
  expect(open?.value).toBe('open')
  cache.expire('pr')
  await cache.load('pr', async () => null)
  expect(cache.readSnapshot('pr')).toBe(open)
  await cache.load('pr', async () => 'merged')
  expect(seen).toEqual(['open', 'merged'])

  unsubscribe()
  cache.expire('pr')
  await cache.load('pr', async () => 'merged')
  expect(seen).toEqual(['open', 'merged'])
})
