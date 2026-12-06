import { describe, expect, it } from 'vitest'
import { createHoverPreviewCache } from './native-chat-hover-preview-cache'

describe('createHoverPreviewCache clear', () => {
  it('drops settled and in-flight answers so read returns null and the next load asks again', async () => {
    const cache = createHoverPreviewCache<string>({ freshMs: 60_000, maxEntries: 10 })
    let calls = 0
    const fetch = async (): Promise<string> => `answer ${++calls}`
    await cache.load('a', fetch)
    const inFlight = cache.load('b', fetch)
    expect(cache.read('a')).toBe('answer 1')

    cache.clear()
    await inFlight

    expect(cache.read('a')).toBeNull()
    expect(cache.read('b')).toBeNull()
    expect(await cache.load('a', fetch)).toBe('answer 3')
  })
})
