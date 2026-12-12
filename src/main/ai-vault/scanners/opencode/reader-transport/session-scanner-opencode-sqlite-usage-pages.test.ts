import { expect, it } from 'vitest'
import {
  createUsagePageReader,
  sendUsagePages
} from './session-scanner-opencode-sqlite-usage-pages'

it('commits one complete SQLite response across byte-limited usage pages', () => {
  const row = {
    kind: 'step',
    model: '模型',
    timestamp: null,
    attempts: [],
    primary: { inputTokens: 12, cachedInputTokens: 5, outputTokens: 2, reasoningOutputTokens: null }
  }
  const calls = [1, 2, 3].map((index) => ({ ...row, index }))
  const ancestorIds = Array.from({ length: 12 }, (_, n) => String(n).padStart(36, '0'))
  const pages: string[] = []
  const value = sendUsagePages(7, { calls, ancestorIds }, (line) => pages.push(line), 256)
  const read = createUsagePageReader(7)
  const end = { id: 7, ok: true, value }
  expect(Buffer.byteLength(JSON.stringify(end))).toBeLessThanOrEqual(256)
  for (const line of pages) {
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(256)
    expect(read(JSON.parse(line))).toBeNull()
  }
  expect(read(end)).toEqual({ id: 7, ok: true, value: { calls, ancestorIds } })
  const interrupted = createUsagePageReader(7)
  for (const line of pages.slice(0, -1)) {
    interrupted(JSON.parse(line))
  }
  expect(() => interrupted(end)).toThrow(/Incomplete/)
  expect(() => interrupted(JSON.parse(pages[0]))).toThrow(/Invalid/)
})
