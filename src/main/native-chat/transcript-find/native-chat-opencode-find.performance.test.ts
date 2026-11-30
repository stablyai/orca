import { expect, it, vi } from 'vitest'
import { findInOpenCodeTranscript } from './native-chat-opencode-find'

const { discover, readPage, stat } = vi.hoisted(() => ({
  discover: vi.fn(async (sessionId: string) => `/transcripts/${sessionId}.db`),
  readPage: vi.fn(),
  stat: vi.fn(async (path: string) => ({ identity: path, size: 1024, mtimeMs: 1, ctimeMs: 1 }))
}))

vi.mock('../transcript-history/opencode/transcript-opencode-database', () => ({
  discoverOpenCodeTranscriptDatabase: discover
}))
vi.mock(
  '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn',
  () => ({
    readOpenCodeFindPageViaWorker: readPage
  })
)
vi.mock('../transcript-watching/transcript-file-version', () => ({
  readTranscriptFileVersion: stat
}))

it('opens no reader pages when stepping between two unchanged searches at N and 10N', async () => {
  for (const [depth, pages] of [
    [2400, 10],
    [24000, 94]
  ] as const) {
    readPage.mockReset().mockImplementation(({ sessionId, beforeMessageRowId = depth + 1 }) => {
      const from = Math.max(1, beforeMessageRowId - 256)
      return {
        documents: Array.from({ length: beforeMessageRowId - from }, (_, index) => ({
          entryId: `${sessionId}:${from + index}`,
          count: 1
        })),
        beforeMessageRowId: from,
        hasMore: from > 1
      }
    })
    discover.mockClear()
    const first = `first-${depth}`
    const second = `second-${depth}`
    const search = (sessionId: string, index: number) =>
      findInOpenCodeTranscript({ agent: 'opencode', sessionId, input: { query: 'needle', index } })
    await search(first, 0)
    await search(second, 0)
    expect(readPage).toHaveBeenCalledTimes(pages * 2)
    expect(discover).toHaveBeenCalledTimes(2)
    readPage.mockClear()
    discover.mockClear()
    for (const [sessionId, index] of [
      [first, 950],
      [second, 1700],
      [first, 340]
    ] as const) {
      const found = await search(sessionId, index)
      expect(found).toMatchObject({
        totalMatches: depth,
        activeIndex: index,
        match: { entryId: `${sessionId}:${index + 1}`, occurrence: 0 }
      })
    }
    expect(readPage).not.toHaveBeenCalled()
    expect(discover).not.toHaveBeenCalled()
  }
})
