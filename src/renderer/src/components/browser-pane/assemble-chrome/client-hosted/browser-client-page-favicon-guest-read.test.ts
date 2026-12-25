import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { BrowserGuestFaviconReader } from './browser-client-page-favicon-guest-read'

const PNG_16 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGNQcEj4TwlmGDVg1IBRA4aLAQDSpr8QjSLELAAAAABJRU5ErkJggg=='
const PAGE_URL = 'http://127.0.0.1:3773/app'
const icon = (name: string): string => `http://127.0.0.1:3773/${name}.ico`

describe('BrowserGuestFaviconReader', () => {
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
