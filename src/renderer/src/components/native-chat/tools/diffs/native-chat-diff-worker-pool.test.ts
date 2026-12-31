import type * as PierreDiffs from '@pierre/diffs'
import { expect, it, vi } from 'vitest'
import { highlighterFailedFor, warmNativeChatDiffHighlighter } from './native-chat-diff-worker-pool'

const { offline } = vi.hoisted(() => ({ offline: new Set<string>() }))

vi.mock('@pierre/diffs/worker/worker.js?worker', () => ({ default: class {} }))
vi.mock('@/lib/syntax-highlighting/pierre-highlights-loader', () => ({
  ensurePierreHighlightsLoaded: async () => {},
  isPierreHighlightsReady: () => true,
  subscribePierreHighlightsReady: () => () => {}
}))
vi.mock('@pierre/diffs', async (importOriginal) => ({
  ...(await importOriginal<typeof PierreDiffs>()),
  preloadHighlighter: async ({ langs }: { langs: string[] }) => {
    if (langs.some((language) => offline.has(language))) {
      throw new Error('offline')
    }
  }
}))

it('fails only the language that did not load, whichever settles last, until its own retry loads it', async () => {
  const warm = async (path: string) => {
    warmNativeChatDiffHighlighter(path)
    await new Promise((resolve) => setImmediate(resolve))
  }
  offline.add('python')
  await warm('a.ts')
  await warm('b.py')
  expect(highlighterFailedFor('a.ts')).toBe(false)
  expect(highlighterFailedFor('b.py')).toBe(true)

  await warm('c.go')
  expect(highlighterFailedFor('b.py')).toBe(true)

  offline.clear()
  await warm('b.py')
  expect(highlighterFailedFor('b.py')).toBe(false)
})
