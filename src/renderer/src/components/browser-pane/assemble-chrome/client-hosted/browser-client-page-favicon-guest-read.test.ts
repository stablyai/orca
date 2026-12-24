import { describe, expect, it, vi } from 'vitest'
import { BrowserGuestFaviconReader } from './browser-client-page-favicon-guest-read'

const PNG_16 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGNQcEj4TwlmGDVg1IBRA4aLAQDSpr8QjSLELAAAAABJRU5ErkJggg=='
const icon = (name: string): string => `http://127.0.0.1:3773/${name}.ico`

describe('BrowserGuestFaviconReader', () => {
  it('reads each icon once and caches the validated answer', async () => {
    const execute = vi.fn(async (_script: string) => PNG_16)
    const reader = new BrowserGuestFaviconReader(execute)
    await expect(reader.read(icon('a'))).resolves.toBe(PNG_16)
    await expect(reader.read(icon('a'))).resolves.toBe(PNG_16)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute.mock.calls[0]?.[0]).toContain(JSON.stringify(icon('a')))
  })

  it('falls back to null and caches failures and invalid answers', async () => {
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error('guest gone'))
      .mockResolvedValue('data:image/png;base64,R0lGODlhEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    const reader = new BrowserGuestFaviconReader(execute)
    await expect(reader.read(icon('broken'))).resolves.toBeNull()
    await expect(reader.read(icon('broken'))).resolves.toBeNull()
    await expect(reader.read(icon('lying'))).resolves.toBeNull()
    await expect(reader.read(icon('lying'))).resolves.toBeNull()
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('drops reads past five unanswered, without caching the drop', async () => {
    const resolvers: ((value: string) => void)[] = []
    const execute = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve)
        })
    )
    const reader = new BrowserGuestFaviconReader(execute)
    const pending = ['a', 'b', 'c', 'd', 'e'].map((name) => reader.read(icon(name)))
    await expect(reader.read(icon('f'))).resolves.toBeNull()
    expect(execute).toHaveBeenCalledTimes(5)
    resolvers[0]?.(PNG_16)
    await expect(pending[0]).resolves.toBe(PNG_16)
    const retry = reader.read(icon('f'))
    expect(execute).toHaveBeenCalledTimes(6)
    resolvers[5]?.(PNG_16)
    await expect(retry).resolves.toBe(PNG_16)
    for (const resolve of resolvers.slice(1, 5)) {
      resolve(PNG_16)
    }
    await Promise.all(pending)
  })
})
