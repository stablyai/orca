import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { BrowserGuestFaviconReader } from './browser-client-page-favicon-guest-read'

const PNG_16 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGNQcEj4TwlmGDVg1IBRA4aLAQDSpr8QjSLELAAAAABJRU5ErkJggg=='
const PAGE_URL = 'http://127.0.0.1:3773/app'
const icon = (name: string): string => `http://127.0.0.1:3773/${name}.ico`

describe('BrowserGuestFaviconReader', () => {
  it('reads each icon once and caches the validated answer', async () => {
    const execute = vi.fn(async (_script: string) => PNG_16)
    const reader = new BrowserGuestFaviconReader(execute)
    await expect(reader.read(icon('a'), PAGE_URL)).resolves.toBe(PNG_16)
    await expect(reader.read(icon('a'), PAGE_URL)).resolves.toBe(PNG_16)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute.mock.calls[0]?.[0]).toContain(JSON.stringify(icon('a')))
  })

  it('reads a failed icon again on the next request', async () => {
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error('guest gone'))
      .mockResolvedValueOnce('data:image/png;base64,R0lGODlhEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
      .mockResolvedValue(PNG_16)
    const reader = new BrowserGuestFaviconReader(execute)
    await expect(reader.read(icon('a'), PAGE_URL)).resolves.toBeNull()
    await expect(reader.read(icon('a'), PAGE_URL)).resolves.toBeNull()
    await expect(reader.read(icon('a'), PAGE_URL)).resolves.toBe(PNG_16)
  })

  it('frees the slots and icons of reads a navigation cut off', async () => {
    vi.useFakeTimers()
    try {
      const execute = vi.fn((_script: string) => new Promise<unknown>(() => {}))
      const reader = new BrowserGuestFaviconReader(execute)
      const cutOff = ['a', 'b', 'c', 'd', 'e'].map((name) => reader.read(icon(name), PAGE_URL))
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(Promise.all(cutOff)).resolves.toEqual([null, null, null, null, null])
      execute.mockResolvedValue(PNG_16)
      await expect(reader.read(icon('a'), PAGE_URL)).resolves.toBe(PNG_16)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the slots and icons of new reads when a forgotten read answers late', async () => {
    const answers: ((answer: unknown) => void)[] = []
    const execute = vi.fn(
      (_script: string) => new Promise<unknown>((resolve) => answers.push(resolve))
    )
    const reader = new BrowserGuestFaviconReader(execute)
    const names = ['a', 'b', 'c', 'd', 'e']
    const forgotten = names.map((name) => reader.read(icon(name), PAGE_URL))
    reader.forgetDocument()
    const current = names.map((name) => reader.read(icon(name), PAGE_URL))
    expect(execute).toHaveBeenCalledTimes(10)

    for (const answerForgotten of answers.slice(0, 5)) {
      answerForgotten(null)
    }
    await Promise.all(forgotten)
    expect(reader.read(icon('a'), PAGE_URL)).toBe(current[0])
    await expect(reader.read(icon('f'), PAGE_URL)).resolves.toBeNull()
    expect(execute).toHaveBeenCalledTimes(10)

    answers[5]?.(PNG_16)
    await expect(current[0]).resolves.toBe(PNG_16)
    await expect(reader.read(icon('a'), PAGE_URL)).resolves.toBe(PNG_16)
    expect(execute).toHaveBeenCalledTimes(10)
    reader.forgetDocument()
    void reader.read(icon('a'), PAGE_URL)
    expect(execute).toHaveBeenCalledTimes(11)
  })

  it('reads only the newest inline icon of a burst, and remembers none', async () => {
    vi.useFakeTimers()
    try {
      const execute = vi.fn(async (_script: string) => PNG_16)
      const reader = new BrowserGuestFaviconReader(execute)
      const badge = (count: number): string =>
        `data:image/png;base64,${String(count).padStart(3000, 'A')}`
      await expect(reader.read(badge(0), PAGE_URL)).resolves.toBe(PNG_16)
      const burst = Array.from({ length: 100 }, (_, count) => reader.read(badge(count), PAGE_URL))
      await vi.runAllTimersAsync()
      await expect(burst[0]).resolves.toBeNull()
      await expect(burst[99]).resolves.toBe(PNG_16)
      expect(execute).toHaveBeenCalledTimes(2)
      expect(execute.mock.calls[1]?.[0]).toContain(badge(99))
      await expect(reader.read(badge(99), PAGE_URL)).resolves.toBe(PNG_16)
      expect(execute).toHaveBeenCalledTimes(3)
      void reader.read(badge(1), PAGE_URL)
      reader.forgetDocument()
      await vi.runAllTimersAsync()
      expect(execute).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps at most 32 icons', async () => {
    const execute = vi.fn(async (_script: string) => PNG_16)
    const reader = new BrowserGuestFaviconReader(execute)
    for (let index = 0; index <= 32; index += 1) {
      await reader.read(icon(`frame-${index}`), PAGE_URL)
    }
    await reader.read(icon('frame-32'), PAGE_URL)
    expect(execute).toHaveBeenCalledTimes(33)
    await reader.read(icon('frame-0'), PAGE_URL)
    expect(execute).toHaveBeenCalledTimes(34)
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
    const pending = ['a', 'b', 'c', 'd', 'e'].map((name) => reader.read(icon(name), PAGE_URL))
    await expect(reader.read(icon('f'), PAGE_URL)).resolves.toBeNull()
    expect(execute).toHaveBeenCalledTimes(5)
    resolvers[0]?.(PNG_16)
    await expect(pending[0]).resolves.toBe(PNG_16)
    const retry = reader.read(icon('f'), PAGE_URL)
    expect(execute).toHaveBeenCalledTimes(6)
    resolvers[5]?.(PNG_16)
    await expect(retry).resolves.toBe(PNG_16)
    for (const resolve of resolvers.slice(1, 5)) {
      resolve(PNG_16)
    }
    await Promise.all(pending)
  })

  it.each([icon('a'), PNG_16])('never lets another site see the icon %s', async (iconUrl) => {
    const execute = vi.fn(async (_script: string) => PNG_16)
    await new BrowserGuestFaviconReader(execute).read(iconUrl, PAGE_URL)
    const seenBy = (origin: string): { answer: unknown; seen: string[] } => {
      const seen: string[] = []
      class HookedPromise {
        constructor(executor: unknown) {
          seen.push(String(executor))
        }
      }
      const page = { location: { origin }, Promise: HookedPromise }
      return { answer: runInNewContext(execute.mock.calls[0]?.[0] ?? '', page), seen }
    }
    expect(seenBy('https://example.com')).toEqual({ answer: null, seen: [] })
    expect(seenBy('http://127.0.0.1:3773').seen.join()).toContain(iconUrl)
  })
})
